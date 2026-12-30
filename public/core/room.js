// One group's game room. It knows nothing about networks or timers: a host passes it
// messages, calls tick() at `deadline`, and sends each player their own view().
import { rollBoard, isPath, wordOn, solve } from './board.js';
import { Dictionary, WordList, cleanWord, emptyChanges } from './words.js';
import { addRound, addRecords, newStats, earned } from './stats.js';
import { points, scoreRound } from './scoring.js';
import { MIN, dayOf, makePuzzle, fits, honeyPoints, isPangram, scoreOf, addDay, newHoneyStats, honeyEarned } from './honeycomb.js';
import { LENGTH, markGuess, pickAnswer, solvedIn, finished, fivePoints, addFive, fiveEarned } from './five.js';

const COUNTDOWN = 3500;
const GRACE = 1200; // lets a word sent on the buzzer arrive
const MAX_PLAYERS = 12;
const MAX_WORDS = 500;

export const SETTINGS = {
  size: [4, 5],
  seconds: [60, 120, 180, 300],
  minLength: [3, 4],
  cancelShared: [true, false],
};

export const newRoomState = () => ({
  v: 1,
  phase: 'lobby', // lobby, countdown, playing, results
  settings: { size: 4, seconds: 180, minLength: 3, cancelShared: true },
  players: {}, // id: {id, name, token, wins, points}
  changes: emptyChanges(), // this group's dictionary
  round: null,
  rounds: 0,
  statsFrom: 1, // missing in groups saved before stats existed
});

export class Room {
  // The dictionary is part of the room's state unless one is passed in (practice does).
  constructor({ state = newRoomState(), full, common, dictionary, now = Date.now, random = Math.random }) {
    Object.assign(this, { state, common, now, random });
    this.dictionary = dictionary ?? new Dictionary(full, (state.changes ||= emptyChanges()));
    if (dictionary) delete state.changes;
    this.online = new Map(); // player id: open connections
    // Older groups kept only wins and points. Start those again so every stat counts from the same day.
    if (!state.statsFrom) {
      for (const p of Object.values(state.players)) { p.wins = p.points = 0; delete p.stats; }
      delete state.records;
      state.statsFrom = 1;
    }
  }

  // Who may change settings and remove players: the group's creator until they pass it on.
  get host() {
    const { host, players } = this.state;
    return players[host] ? host : Object.keys(players)[0];
  }

  get deadline() {
    const { phase, round } = this.state;
    if (phase === 'countdown') return round.startsAt;
    if (phase === 'playing') return round.endsAt + GRACE;
    return null;
  }

  // Returns true when the phase changed.
  tick() {
    const s = this.state;
    if (s.phase === 'countdown' && this.now() >= s.round.startsAt) {
      s.phase = 'playing';
      return true;
    }
    if (s.phase === 'playing' && this.now() >= this.deadline) {
      this.finish();
      return true;
    }
    return false;
  }

  join({ token, name }) {
    token = String(token ?? '').slice(0, 64);
    name = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 14);
    if (token.length < 8) return { error: 'bad-token' };
    const all = Object.values(this.state.players);
    let p = all.find((x) => x.token === token);
    if (p) {
      if (name && !all.some((x) => x !== p && same(x.name, name))) p.name = name;
      return { id: p.id };
    }
    if (!name) return { error: 'need-name' };
    p = all.find((x) => same(x.name, name));
    if (p) {
      // Same person on a new phone or browser. Only allowed while their seat is empty.
      if (this.online.get(p.id)) return { error: 'name-taken' };
      p.token = token;
      return { id: p.id };
    }
    if (all.length >= MAX_PLAYERS) return { error: 'full' };
    let n = 1;
    while (this.state.players['p' + n]) n++;
    p = { id: 'p' + n, name, token, wins: 0, points: 0 };
    this.state.players[p.id] = p;
    return { id: p.id };
  }

  connect(id) {
    this.daily();
    this.online.set(id, (this.online.get(id) || 0) + 1);
  }

  disconnect(id) {
    this.online.set(id, Math.max(0, (this.online.get(id) || 0) - 1));
  }

  // Returns {changed, reply}. `changed` means everyone needs a new view.
  handle(id, m) {
    const s = this.state;
    const ticked = this.tick();
    const late = this.daily() || ticked;
    const done = (changed = false, reply) => ({ changed: changed || late, reply });
    if (!s.players[id] || !m) return done();
    const between = s.phase === 'lobby' || s.phase === 'results';
    switch (m.t) {
      case 'word':
        return done(...this.word(id, m));
      case 'honey':
        return done(...this.honey(id, m));
      case 'five':
        return done(...this.guess(id, m));
      case 'start':
        if (!between) return done();
        this.start();
        return done(true);
      case 'done':
        if (s.phase !== 'playing') return done();
        s.round.done[id] = !!m.on;
        if (Object.keys(s.players).every((p) => !this.online.get(p) || s.round.done[p])) this.finish();
        return done(true);
      case 'host':
        if (id !== this.host || !Object.hasOwn(s.players, String(m.id))) return done();
        s.host = m.id;
        return done(true);
      case 'settings':
        if (!between || id !== this.host) return done();
        for (const [k, allowed] of Object.entries(SETTINGS)) {
          if (allowed.includes(m.settings?.[k])) s.settings[k] = m.settings[k];
        }
        return done(true);
      case 'lobby':
        if (s.phase !== 'results') return done();
        this.commit();
        s.phase = 'lobby';
        return done(true);
      case 'dict': {
        // Changing the dictionary mid-round would hint at words, so wait for the end.
        const w = cleanWord(m.word);
        if (!between || w.length < 3) return done();
        if (!this.dictionary.set(w, !!m.allowed, m.definition, s.players[id].name)) {
          return done(false, { t: 'undefined-word', word: w });
        }
        return done(true, { t: 'dict-ok', word: w });
      }
      case 'remove':
        if (!between || id !== this.host || this.online.get(m.id) || !Object.hasOwn(s.players, String(m.id))) return done();
        delete s.players[m.id];
        if (s.round) delete s.round.entries[m.id];
        delete s.honey?.found[m.id];
        delete s.five?.guesses[m.id];
        return done(true);
      default:
        return done();
    }
  }

  word(id, { n, round, path }) {
    const s = this.state;
    const say = (why, extra) => [why === 'ok', { t: 'word', n, why, ...extra }];
    if (s.phase !== 'playing' || round !== s.rounds) return say('closed');
    if (!isPath(s.round.board, path)) return say('bad');
    const w = wordOn(s.round.board, path);
    const mine = (s.round.entries[id] ||= []);
    if (w.length < s.round.minLength) return say('short', { w });
    if (mine.includes(w)) return say(this.dictionary.has(w) ? 'again' : 'no', { w });
    if (mine.length >= MAX_WORDS) return say('closed');
    mine.push(w); // kept even if unknown, so it can be added to the dictionary afterwards
    return this.dictionary.has(w) ? say('ok', { w, pts: points(w) }) : say('no', { w });
  }

  // Closes yesterday's puzzles and makes today's. Returns true if it did.
  daily() {
    const honey = this.honeyDay();
    const five = this.fiveDay();
    return honey || five;
  }

  fiveDay() {
    const s = this.state;
    const day = dayOf(this.now());
    const old = s.five;
    if (old?.day === day) return false;
    let last = old?.last || null;
    const played = old ? Object.keys(old.guesses).filter((id) => s.players[id] && old.guesses[id].length) : [];
    if (played.length) {
      const table = played.map((id) => ({ id, name: s.players[id].name, tries: solvedIn(old.guesses[id], old.answer) }));
      const best = Math.min(...table.map((x) => x.tries || Infinity));
      for (const { id, tries } of table) {
        const p = s.players[id];
        p.five = addFive(p.five, old.guesses[id], old.answer, old.day);
        // A win needs someone to beat.
        if (table.length > 1 && tries === best) p.five.wins++;
      }
      table.sort((a, b) => (a.tries || 99) - (b.tries || 99));
      last = { day: old.day, answer: old.answer, table: table.map(({ name, tries }) => ({ name, tries })) };
    }
    const used = [...(old?.used || []), ...(old ? [old.answer] : [])].slice(-1000);
    s.five = { day, answer: pickAnswer(this.common, this.dictionary, used, this.random), guesses: {}, used, last };
    return true;
  }

  guess(id, { day, word }) {
    const f = this.state.five;
    const w = cleanWord(word);
    const say = (why) => [why === 'ok', { t: 'five', word: w, why }];
    if (day !== f.day) return say('new-day');
    const mine = f.guesses[id] || [];
    if (finished(mine, f.answer)) return say('over');
    if (w.length !== LENGTH) return say('short');
    // The answer always counts, even if someone removes it from the dictionary mid-day.
    if (w !== f.answer && !this.dictionary.has(w)) return say('no');
    if (mine.includes(w)) return say('again');
    f.guesses[id] = [...mine, w];
    return say('ok');
  }

  honeyDay() {
    const s = this.state;
    const day = dayOf(this.now());
    if (s.honey?.day === day) return false;
    let last = s.honey?.last || null;
    const old = s.honey;
    const played = old ? Object.keys(old.found).filter((id) => s.players[id] && this.honeyWords(id).length) : [];
    if (played.length) {
      const table = played.map((id) => ({ id, name: s.players[id].name, score: scoreOf(this.honeyWords(id), old.letters) })).sort((a, b) => b.score - a.score);
      for (const { id, score } of table) {
        const p = s.players[id];
        p.honey = addDay(p.honey, this.honeyWords(id), old);
        // A win needs someone to beat.
        if (table.length > 1 && score === table[0].score) p.honey.wins++;
      }
      const said = new Set(played.flatMap((id) => old.found[id]));
      last = { day: old.day, letters: old.letters, center: old.center, table: table.map(({ name, score }) => ({ name, score })), missed: byLength(old.common.filter((w) => !said.has(w) && this.dictionary.has(w))).slice(0, 24) };
    }
    s.honey = { day, ...makePuzzle(this.common, this.random), found: {}, last };
    return true;
  }

  // A player's words today that still count.
  honeyWords(id) {
    return (this.state.honey.found[id] || []).filter((w) => this.dictionary.has(w));
  }

  honey(id, { day, word }) {
    const h = this.state.honey;
    const w = cleanWord(word);
    const say = (why, extra) => [why === 'ok', { t: 'honey', word: w, why, ...extra }];
    if (day !== h.day) return say('new-day');
    if (w.length < MIN) return say('short');
    if (!fits(w, h.letters, h.center)) return say(w.includes(h.center) ? 'letters' : 'center');
    if (!this.dictionary.has(w)) return say('no');
    const mine = (h.found[id] ||= []);
    if (mine.includes(w)) return say('again');
    if (mine.length >= MAX_WORDS) return say('full');
    mine.push(w);
    return say('ok', { pts: honeyPoints(w, h.letters), pangram: isPangram(w, h.letters) });
  }

  start() {
    const s = this.state;
    if (s.phase === 'results') this.commit();
    const { size, seconds, minLength, cancelShared } = s.settings;
    // Re-roll dull boards: want a fair number of everyday words.
    const want = size === 4 ? 45 : 90;
    let best = null;
    for (let i = 0; i < 12 && !(best?.words >= want); i++) {
      const board = rollBoard(size, this.random);
      const words = solve(board, this.common, minLength).size;
      if (!best || words > best.words) best = { board, words };
    }
    const startsAt = this.now() + COUNTDOWN;
    s.rounds++;
    s.phase = 'countdown';
    s.round = {
      board: best.board, startsAt, endsAt: startsAt + seconds * 1000,
      minLength, cancelShared, entries: {}, done: {}, missed: null, longest: null,
    };
  }

  finish() {
    const s = this.state;
    s.phase = 'results';
    const { board, minLength } = s.round;
    s.round.missed = byLength(solve(board, this.common, minLength).keys());
    s.round.longest = this.longestOnBoard();
  }

  // The longest words in the base list that this board holds. Extra ones are kept
  // in case some are later removed from the dictionary.
  longestOnBoard() {
    const { board, minLength } = this.state.round;
    return byLength(solve(board, this.dictionary.base, minLength).keys()).slice(0, 30);
  }

  // The top few, counting this group's own changes, with who found each.
  longest() {
    const r = this.state.round;
    const added = this.dictionary.changes.added;
    const extra = added.length ? solve(r.board, new WordList(added.join('\n') + '\n'), r.minLength).keys() : [];
    const all = byLength(new Set([...(r.longest ||= this.longestOnBoard()), ...extra])).filter((w) => this.dictionary.has(w));
    return all.slice(0, 5).map((w) => ({
      w, everyday: this.common.has(w),
      by: Object.keys(r.entries).filter((id) => r.entries[id].includes(w)),
    }));
  }

  scores() {
    return scoreRound(this.state.round.entries, this.dictionary, this.state.round);
  }

  // Points and wins this round adds to the running tally, recomputed if the dictionary changes.
  gains() {
    const s = this.state;
    if (s.phase !== 'results') return {};
    const scores = this.scores();
    const top = Math.max(0, ...Object.values(scores).map((x) => x.total));
    return Object.fromEntries(Object.entries(scores).map(([id, x]) =>
      [id, { points: x.total, wins: top > 0 && x.total === top ? 1 : 0 }]));
  }

  commit() {
    if (this.state.phase !== 'results') return;
    const s = this.state;
    const scores = this.scores();
    s.records = addRecords(s.records, scores, s.players);
    for (const [id, g] of Object.entries(this.gains())) {
      const p = s.players[id];
      if (!p) continue;
      p.stats = addRound(p.stats, scores[id], g.wins > 0);
      p.points += g.points;
      p.wins += g.wins;
    }
  }

  view(id) {
    this.daily();
    const s = this.state;
    const r = s.round;
    const gains = this.gains();
    const v = {
      t: 'state', you: id, now: this.now(), phase: s.phase, rounds: s.rounds,
      settings: s.settings, changes: this.dictionary.changes, host: this.host,
    };
    // While results are showing, stats include that round, though it is not yet committed.
    const scores = s.phase === 'results' ? this.scores() : null;
    v.records = scores ? addRecords(s.records, scores, s.players) : s.records || addRecords(undefined, {}, {});
    v.players = Object.values(s.players).map((p) => {
      const wins = p.wins + (gains[p.id]?.wins || 0);
      const before = p.stats || newStats();
      const stats = scores ? addRound(before, scores[p.id], gains[p.id]?.wins > 0) : before;
      const badges = earned(stats, wins);
      const had = earned(before, p.wins);
      const comb = addDay(p.honey, this.honeyWords(p.id), s.honey);
      const combBadges = honeyEarned(comb);
      // Today counts once it is solved or used up, so a half-done puzzle never breaks a streak.
      const tried = s.five.guesses[p.id] || [];
      const five = addFive(p.five, finished(tried, s.five.answer) ? tried : [], s.five.answer, s.five.day);
      const fiveBadges = fiveEarned(five);
      return {
        id: p.id, name: p.name, online: !!this.online.get(p.id),
        wins, points: p.points + (gains[p.id]?.points || 0),
        stats, badges, fresh: scores ? badges.filter((b) => !had.includes(b)) : [],
        games: {
          cubes: { wins, points: p.points + (gains[p.id]?.points || 0), rounds: stats.rounds, badges: badges.length },
          honeycomb: { wins: comb.wins, points: comb.points, rounds: comb.days, badges: combBadges.length },
          five: { wins: five.wins, points: five.points, rounds: five.days, badges: fiveBadges.length },
        },
        honey: { stats: comb, badges: combBadges },
        five: { stats: five, badges: fiveBadges },
      };
    });
    const h = s.honey;
    v.honey = {
      day: h.day, letters: h.letters, center: h.center, goal: h.goal, last: h.last,
      words: this.honeyWords(id).map((w) => ({ w, pts: honeyPoints(w, h.letters), pangram: isPangram(w, h.letters) })),
      // Other people's scores only: their words would give the puzzle away.
      table: Object.keys(h.found).filter((p) => s.players[p] && this.honeyWords(p).length)
        .map((p) => ({ id: p, score: scoreOf(this.honeyWords(p), h.letters), words: this.honeyWords(p).length }))
        .sort((a, b) => b.score - a.score),
    };
    const f = s.five;
    const own = f.guesses[id] || [];
    v.five = {
      day: f.day, last: f.last,
      rows: own.map((w) => ({ w, marks: markGuess(w, f.answer) })),
      // The word is only sent to someone who has finished.
      answer: finished(own, f.answer) ? f.answer : null,
      solved: solvedIn(own, f.answer),
      table: Object.keys(f.guesses).filter((p) => s.players[p] && f.guesses[p].length)
        .map((p) => ({ id: p, tries: f.guesses[p].length, solved: !!solvedIn(f.guesses[p], f.answer), done: finished(f.guesses[p], f.answer) })),
    };
    if (s.phase === 'countdown') v.round = { startsAt: r.startsAt, size: Math.sqrt(r.board.length) };
    if (s.phase === 'playing') {
      const known = (list = []) => list.filter((w) => this.dictionary.has(w));
      v.round = {
        board: r.board, startsAt: r.startsAt, endsAt: r.endsAt, minLength: r.minLength,
        mine: known(r.entries[id]).map((w) => ({ w, pts: points(w) })),
        counts: Object.fromEntries(Object.keys(s.players).map((p) => [p, known(r.entries[p]).length])),
        done: r.done,
      };
    }
    if (s.phase === 'results') {
      const said = new Set(Object.values(r.entries).flat());
      const missed = r.missed.filter((w) => !said.has(w) && this.dictionary.has(w));
      v.round = { board: r.board, cancelShared: r.cancelShared, scores, missed: missed.slice(0, 24), missedCount: missed.length, longest: this.longest() };
    }
    return v;
  }
}

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const byLength = (words) => [...words].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
