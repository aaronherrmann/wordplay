import { fits, isPangram } from '../public/core/honeycomb.js';
import { evaluate } from '../public/core/tiles.js';
import { pickMove } from '../public/core/tilebot.js';
import { markGuess } from '../public/core/five.js';
import { standings } from '../public/core/games.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rollBoard, isPath, solve, wordOn } from '../public/core/board.js';
import { WordList, Dictionary } from '../public/core/words.js';
import { points, scoreRound } from '../public/core/scoring.js';
import { Room, newRoomState } from '../public/core/room.js';

const load = (f) => fs.readFileSync(new URL('../public/words/' + f, import.meta.url), 'utf8');
const text = load('../../words/wow24.txt');
const full = new WordList(text);
const common = new WordList(load('common.txt'));

test('word list search agrees with a set', () => {
  const all = text.trim().split('\n');
  const set = new Set(all);
  for (let i = 0; i < all.length; i += 97) assert.equal(full.find(all[i]), 2, all[i]);
  for (const w of [all[0], all.at(-1)]) assert.ok(full.has(w));
  for (const w of ['zzzz', 'aaa', 'qzx', 'catz']) assert.equal(full.has(w), set.has(w), w);
  assert.equal(full.find('quizz'), 1);
  assert.equal(full.find('zzzzzz'), 0);
});

test('boards have the right tiles and only one q, as qu', () => {
  for (const size of [4, 5]) for (let i = 0; i < 200; i++) {
    const b = rollBoard(size);
    assert.equal(b.length, size * size);
    assert.ok(b.every((t) => t === 'qu' || /^[a-pr-z]$/.test(t)));
  }
});

test('paths must touch and not reuse a tile', () => {
  const b = 'catsxxxxxxxxxxxx'.split('');
  assert.ok(isPath(b, [0, 1, 2]));
  assert.ok(!isPath(b, [0, 2]));
  assert.ok(!isPath(b, [0, 1, 0]));
  assert.ok(!isPath(b, [3, 4])); // no wrapping round the edge
  for (const bad of [null, [], ['0'], [-1], [16], [0.5]]) assert.ok(!isPath(b, bad));
});

test('solver finds exactly the words that a brute-force check finds', () => {
  const b = ['qu', 'i', 't', 'e', 's', 'a', 'r', 'n', 'l', 'o', 'd', 'g', 'm', 'e', 'p', 'h'];
  const found = solve(b, full);
  for (const [w, p] of found) { assert.ok(isPath(b, p)); assert.equal(wordOn(b, p), w); }
  const can = (w, at, used) => !w || b.some((t, i) => !used.includes(i) && w.startsWith(t) && isPath(b, at == null ? [i] : [at, i]) && can(w.slice(t.length), i, [...used, i]));
  const brute = text.trim().split('\n').filter((w) => w.length >= 3 && can(w, null, []));
  assert.deepEqual([...found.keys()].sort(), brute.sort());
  assert.ok(found.has('quit'));
});

test('scoring', () => {
  assert.deepEqual(['at', 'cat', 'cats', 'coats', 'coated', 'coating', 'coasting', 'abcdefghij'].map(points), [0, 1, 1, 2, 3, 5, 11, 11]);
  const d = new Dictionary(full, { added: [], removed: [] });
  const e = { a: ['cat', 'coats', 'zorbly'], b: ['cat'] };
  assert.equal(scoreRound(e, d, { cancelShared: true }).a.total, 2);
  assert.equal(scoreRound(e, d, { cancelShared: false }).b.total, 1);
  assert.equal(d.set('zorbly', true, 'A person born around 2000', 'Ann'), true); d.set('coats', false);
  assert.equal(scoreRound(e, d, { cancelShared: true }).a.total, 3);
  d.set('zorbly', false); assert.equal(d.set('coats', true), true, 'putting a word back needs no definition');
  assert.deepEqual(d.changes, { added: [], removed: [], definitions: {} });
  d.set('zorbly', true, 'First meaning', 'Ann'); d.set('zorbly', true, 'Second meaning', 'Ben');
  assert.equal(d.changes.definitions.zorbly.text, 'Second meaning');
});

test('a full round, with a dictionary change that re-scores it', () => {
  let clock = 1000;
  const room = new Room({ full, common, now: () => clock });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  room.connect(a); room.connect(b);
  assert.equal(room.join({ token: 'cccccccc', name: 'ann' }).error, 'name-taken');
  room.handle(a, { t: 'start' });
  assert.equal(room.view(a).round.board, undefined, 'the board stays hidden in the countdown');
  clock = room.deadline; room.tick();
  room.state.round.board = ['c', 'a', 't', 's', 'z', 'o', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x'];
  const say = (id, path) => room.handle(id, { t: 'word', n: 1, round: 1, path }).reply.why;
  assert.equal(say(a, [0, 1, 2]), 'ok');
  assert.equal(say(a, [0, 1, 2]), 'again');
  assert.equal(say(b, [0, 1, 2]), 'ok');
  assert.equal(say(a, [0, 1, 2, 3]), 'ok');
  assert.equal(say(b, [4, 5, 0]), 'no');
  assert.equal(say(b, [0, 1]), 'short');
  assert.ok(!JSON.stringify(room.view(b)).includes('cats'), 'other words stay secret while playing');
  assert.ok(!JSON.stringify(room.view(b)).includes('aaaaaaaa'), 'tokens are never sent');
  room.handle(b, { t: 'dict', word: 'zoc', allowed: true, definition: 'A small zoo' });
  assert.deepEqual(room.dictionary.changes.added, [], 'no dictionary changes while playing');
  clock = room.deadline; room.tick();
  assert.equal(say(a, [0, 1, 2]), 'closed');
  let v = room.view(a);
  assert.equal(v.round.scores[a].total, 1);
  assert.equal(v.round.scores[b].total, 0);
  assert.equal(v.players[0].wins, 1);
  for (const definition of [undefined, '', '  ', '?!', 'zoc', ' Zoc. ', {}, 7]) {
    assert.equal(room.handle(b, { t: 'dict', word: 'zoc', allowed: true, definition }).reply.t, 'undefined-word');
  }
  assert.equal(room.view(a).round.scores[b].total, 0, 'no definition, no word');
  room.handle(b, { t: 'dict', word: 'zoc', allowed: true, definition: ' A small   zoo ' });
  v = room.view(a);
  const { at, ...zoc } = v.changes.definitions.zoc;
  assert.deepEqual(zoc, { text: 'A small zoo', by: 'Ben' });
  assert.equal(v.round.scores[b].total, 1);
  assert.deepEqual(v.players.map((p) => p.wins), [1, 1]);
  room.handle(a, { t: 'start' });
  assert.deepEqual(room.view(a).players.map((p) => p.points), [1, 1]);
});

test('starting a round is quick', () => {
  const room = new Room({ full, common });
  room.state.settings.size = 5;
  const t = performance.now();
  for (let i = 0; i < 10; i++) { room.start(); room.finish(); }
  const ms = (performance.now() - t) / 10;
  console.log('ms per 5x5 round', ms.toFixed(1), 'common words', room.state.round.missed.length);
  assert.ok(ms < 1000);
});

test('stats, achievements and the longest words on the board', () => {
  let clock = 1000;
  const room = new Room({ full, common, now: () => clock });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  room.connect(a); room.connect(b);
  const play = () => {
    room.handle(a, { t: 'start' });
    clock = room.deadline; room.tick();
    room.state.round.board = ['m', 'a', 's', 't', 'x', 'r', 'e', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x'];
    room.handle(a, { t: 'word', n: 1, round: room.state.rounds, path: [0, 1, 2, 3, 6, 5] }); // master
    room.handle(b, { t: 'word', n: 2, round: room.state.rounds, path: [0, 1, 2] }); // mas
    clock = room.deadline; room.tick();
    return room.view(a);
  };
  let v = play();
  const [ann, ben] = v.players;
  assert.deepEqual([ann.stats.rounds, ann.stats.words, ann.stats.big, ann.stats.longest, ann.stats.streak], [1, 1, 1, 'master', 1]);
  assert.deepEqual(ann.fresh, ['first-win']);
  assert.deepEqual(ben.fresh, []);
  assert.deepEqual(v.records.longest, { w: 'master', name: 'Ann' });
  const top = v.round.longest;
  const usual = (x) => x.everyday || x.by.length;
  const main = top.filter(usual);
  assert.ok(main.length && main.every((x, i) => !i || x.w.length <= main[i - 1].w.length));
  assert.ok(top.length <= 5 && top.filter((x) => !usual(x)).length <= 1, 'at most one unusual word nobody found');
  assert.ok(top.every((x, i) => usual(x) || (i === top.length - 1 && x.w.length > main[0].w.length)), 'and it comes last');
  assert.deepEqual(top.find((x) => x.w === 'master').by, [a]);
  assert.ok(top.some((x) => x.w !== 'master' && !x.by.length), 'words nobody found are listed too');

  // Changing the dictionary during results changes the list and the stats, with nothing counted twice.
  room.handle(a, { t: 'dict', word: 'master', allowed: false });
  v = room.view(a);
  assert.ok(!v.round.longest.some((x) => x.w === 'master'));
  assert.equal(v.players[0].stats.longest, '');
  room.handle(a, { t: 'dict', word: 'master', allowed: true });
  room.handle(a, { t: 'dict', word: 'maserxt', allowed: true, definition: 'Not on the board' });
  room.handle(a, { t: 'dict', word: 'xxmaster', allowed: true, definition: 'A made up word on the board' });
  assert.equal(room.view(a).round.longest.at(-1).w, 'xxmaster');
  assert.ok(!room.view(a).round.longest.some((x) => x.w === 'maserxt'));
  room.handle(a, { t: 'lobby' });
  room.handle(a, { t: 'lobby' });
  assert.equal(room.view(a).records.rounds, 1);
  v = play(); v = play();
  assert.equal(v.players[0].stats.rounds, 3);
  assert.equal(v.records.rounds, 3);
  assert.ok(v.players[0].fresh.includes('streak3'));
});

test('the leaderboard adds up every game, by wins then badges', () => {
  const player = (name, ...games) => ({ id: name, name, games: Object.fromEntries(games.map(([wins, badges, rounds], i) => ['g' + i, { wins, badges, rounds, points: 0 }])) });
  const table = standings([player('Ann', [1, 1, 3]), player('Ben', [1, 0, 2], [2, 1, 2]), player('Cat', [1, 2, 1])]);
  assert.deepEqual(table.map((p) => [p.name, p.wins, p.badges, p.rounds]), [['Ben', 3, 1, 4], ['Cat', 1, 2, 1], ['Ann', 1, 1, 3]]);
});

test('the daily Honeycomb puzzle: words, scores, and closing the day', () => {
  let clock = Date.parse('2027-01-02T15:00:00Z');
  const room = new Room({ full, common, now: () => clock });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  room.connect(a); room.connect(b);
  const h = room.state.honey;
  assert.equal(h.day, '2027-01-02');
  assert.equal(new Set(h.letters).size, 7);
  assert.ok(h.common.length >= 20 && h.common.length <= 60, `${h.common.length} words`);
  assert.ok(h.common.every((w) => fits(w, h.letters, h.center)));
  assert.ok(h.common.some((w) => isPangram(w, h.letters)));
  const big = h.common.find((w) => isPangram(w, h.letters));
  const say = (id, word, day = h.day) => room.handle(id, { t: 'honey', day, word }).reply;
  assert.equal(say(a, big).why, 'ok');
  assert.equal(say(a, big).why, 'again');
  assert.equal(say(b, h.common.find((w) => w !== big)).why, 'ok');
  assert.equal(say(a, h.center).why, 'short');
  assert.equal(say(a, h.center.repeat(19)).why, 'no');
  assert.equal(room.view(b).honey.words.length, 1, 'other people’s words stay hidden');
  assert.equal(room.view(b).honey.table.length, 2);
  assert.equal(room.view(a).players[0].games.honeycomb.rounds, 1);
  assert.equal(room.view(a).players[0].games.honeycomb.wins, 0, 'no win until the day ends');

  clock += 24 * 3600000;
  assert.equal(say(a, big).why, 'new-day');
  const v = room.view(a);
  assert.equal(v.honey.day, '2027-01-03');
  assert.equal(v.honey.words.length, 0);
  assert.equal(v.honey.last.table[0].name, 'Ann');
  assert.deepEqual(v.players.map((p) => [p.games.honeycomb.wins, p.games.honeycomb.rounds]), [[1, 1], [0, 1]]);
  assert.equal(v.players[0].honey.stats.pangrams, 1);
});

test('marking a guess handles repeated letters', () => {
  assert.deepEqual(markGuess('allee', 'apple'), ['hit', 'near', 'miss', 'miss', 'hit']);
  assert.deepEqual(markGuess('eerie', 'these'), ['near', 'miss', 'miss', 'miss', 'hit']);
});

test('the daily word: shared, secret until you finish, scored when the day closes', () => {
  let clock = Date.parse('2027-01-02T15:00:00Z');
  const room = new Room({ full, common, now: () => clock });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  room.connect(a); room.connect(b);
  const { answer, day } = room.state.five;
  assert.equal(answer.length, 5);
  const wrong = ['about', 'other', 'which'].find((w) => w !== answer);
  const say = (id, word, on = day) => room.handle(id, { t: 'five', day: on, word }).reply.why;
  assert.equal(say(a, 'zzzzz'), 'no');
  room.handle(a, { t: 'dict', word: 'zzzzz', allowed: true, definition: 'Loud snoring' });
  assert.equal(say(a, 'zzzzz'), 'ok', 'the group dictionary counts');
  assert.equal(say(a, answer), 'ok');
  assert.equal(say(a, wrong), 'over');
  assert.equal(say(b, wrong), 'ok');
  let v = room.view(b);
  assert.equal(v.five.answer, null);
  assert.ok(!JSON.stringify(v.five).includes(`"${answer}"`));
  assert.equal(room.view(a).five.answer, answer);
  assert.deepEqual(v.players.map((p) => p.games.five.rounds), [1, 0]);

  clock += 24 * 3600000;
  assert.equal(say(b, answer), 'new-day');
  v = room.view(a);
  assert.equal(v.five.last.answer, answer);
  assert.notEqual(room.state.five.answer, answer);
  assert.deepEqual(v.players.map((p) => [p.games.five.wins, p.games.five.rounds, p.five.stats.solved]), [[1, 1, 1], [0, 1, 0]]);
  assert.equal(say(a, room.state.five.answer, room.state.five.day), 'ok');
  assert.equal(room.view(a).players[0].five.stats.streak, 2);
});

test('timed rounds of Honeycomb and Five Letters, started any time', () => {
  let clock = Date.parse('2027-01-02T15:00:00Z');
  const room = new Room({ full, common, now: () => clock });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  room.connect(a); room.connect(b);
  const begin = (game) => { room.handle(a, { t: 'start', game }); clock = room.deadline; room.tick(); return room.state.round; };
  const say = (id, word) => room.handle(id, { t: 'rword', round: room.state.rounds, word }).reply.why;

  let r = begin('five');
  const answer = r.answer;
  assert.notEqual(answer, room.state.five.answer, 'never the daily word');
  const wrong = ['about', 'other', 'which'].find((w) => w !== answer);
  assert.equal(say(a, 'zzzzz'), 'no');
  assert.equal(say(a, answer), 'ok');
  assert.equal(say(a, wrong), 'over');
  assert.ok(!JSON.stringify(room.view(b).round).includes(`"${answer}"`), 'the word stays secret');
  clock += 1000;
  say(b, answer);
  assert.equal(room.state.phase, 'results', 'ends once everyone has finished');
  let v = room.view(a);
  assert.equal(v.round.answer, answer);
  assert.deepEqual(v.round.unknown[a], ['zzzzz']);
  assert.deepEqual(v.players.map((p) => [p.games.five.wins, p.games.five.rounds, p.games.cubes.rounds]), [[1, 1, 0], [0, 1, 0]]);

  r = begin('honeycomb');
  const [x, y] = r.common;
  assert.equal(say(a, x), 'ok');
  assert.equal(say(a, y), 'ok');
  assert.equal(say(b, x), 'ok');
  room.handle(a, { t: 'done', on: true }); room.handle(b, { t: 'done', on: true });
  v = room.view(a);
  assert.ok(v.round.scores[a].total > v.round.scores[b].total);
  assert.deepEqual(v.players.map((p) => [p.games.honeycomb.wins, p.games.honeycomb.rounds]), [[1, 1], [0, 1]]);

  r = begin(); // back to the cubes, with nothing counted twice
  v = room.view(a);
  assert.deepEqual(v.players.map((p) => [p.games.five.wins, p.games.five.rounds, p.games.honeycomb.wins, p.games.honeycomb.rounds]), [[1, 1, 1, 1], [0, 1, 0, 1]]);
  assert.equal(r.game, 'cubes');
  assert.equal(v.players[0].five.stats.streak, 0, 'timed rounds leave the daily streak alone');
});

test('groups saved before stats existed start again from zero, once', () => {
  const state = newRoomState();
  delete state.statsFrom;
  state.players.p1 = { id: 'p1', name: 'Ann', token: 'aaaaaaaa', wins: 2, points: 9 };
  state.changes.added = ['blorf'];
  const v = new Room({ state, full, common }).view('p1');
  assert.equal(v.records.rounds, 0);
  assert.deepEqual([v.players[0].wins, v.players[0].points, v.players[0].stats.rounds, v.players[0].badges], [0, 0, 0, []]);
  assert.deepEqual(v.changes.added, ['blorf'], 'the dictionary stays');
  state.players.p1.wins = 1;
  assert.equal(new Room({ state, full, common }).view('p1').players[0].wins, 1);
});

test('only the host changes settings or removes players, and can hand that on', () => {
  const room = new Room({ full, common });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  const c = room.join({ token: 'cccccccc', name: 'Cat' }).id;
  room.connect(a); room.connect(b);
  assert.equal(room.view(b).host, a);
  room.handle(b, { t: 'settings', settings: { seconds: 60 } });
  room.handle(b, { t: 'remove', id: c });
  room.handle(b, { t: 'host', id: b });
  assert.equal(room.state.settings.seconds, 180);
  assert.ok(room.state.players[c]);
  assert.equal(room.view(a).host, a);
  room.handle(a, { t: 'host', id: '__proto__' });
  room.handle(a, { t: 'host', id: b });
  room.handle(a, { t: 'settings', settings: { seconds: 300 } });
  assert.equal(room.state.settings.seconds, 180);
  room.handle(b, { t: 'settings', settings: { seconds: 60 } });
  room.handle(b, { t: 'remove', id: c });
  assert.deepEqual([room.state.settings.seconds, room.state.players[c], room.view(a).host], [60, undefined, b]);
});

test('crosspatch: placing, scoring and the words it makes', () => {
  const blank = '.'.repeat(169);
  const at = (r, c) => r * 13 + c;
  const put = (r, c, w, down) => [...w].map((l, i) => ({ at: at(r + (down ? i : 0), c + (down ? 0 : i)), l }));
  assert.equal(evaluate(blank, put(0, 0, 'cat')).error, 'center');
  assert.equal(evaluate(blank, put(6, 6, 'a')).error, 'short');
  const first = evaluate(blank, put(6, 5, 'cat'));
  assert.deepEqual([first.words.map((x) => x.w), first.pts], [['cat'], 3 + 1 + 1]);
  const after = [...blank].map((c, i) => first.fresh.get(i) ?? c).join('');
  assert.equal(evaluate(after, put(0, 0, 'at')).error, 'apart');
  assert.equal(evaluate(after, [{ at: at(7, 5), l: 'a' }, { at: at(8, 6), l: 't' }]).error, 'line');
  assert.equal(evaluate(after, [{ at: at(7, 6), l: 's' }, { at: at(9, 6), l: 't' }]).error, 'gap');
  // One tile can make two words at once.
  assert.deepEqual(evaluate(after, [{ at: at(7, 6), l: 't' }]).words.map((x) => x.w), ['at']);
  assert.deepEqual(evaluate(after, put(7, 6, 'to')).words.map((x) => x.w).sort(), ['at', 'to', 'to']);
  assert.equal(evaluate(blank, put(6, 3, 'zzzzzzz')).sweep, true);
});

test('crosspatch: turns, hidden racks, ending and stats', () => {
  let n = 0;
  const room = new Room({ full: { has: () => true }, common, now: () => ++n, random: () => 0.5 });
  const [a, b, c] = ['Ann', 'Ben', 'Cat'].map((name) => room.join({ token: name + '-token-0', name }).id);
  const send = (id, m) => room.handle(id, { t: 'tiles', ...m }).reply;
  assert.equal(send(a, { do: 'new', with: [] }).why, 'seats');
  const made = send(a, { do: 'new', with: [b] });
  assert.equal(made.why, 'ok');
  assert.equal(room.view(c).tiles.length, 0, 'only players in a game see it');
  const g = room.state.tiles.games[0];
  const [first, second] = g.players;
  assert.equal(room.view(first).tiles[0].rack.length, 7);
  assert.ok(!JSON.stringify(room.view(first)).includes(`"bag":"`), 'the bag stays on the server');
  assert.equal(send(second, { do: 'swap', game: g.id, n: 0, letters: '' }).why, 'turn');
  const word = [...g.racks[first].slice(0, 2)].map((l, i) => ({ at: 84 + i, l: l === '?' ? 'a' : l, blank: l === '?' }));
  assert.equal(send(first, { do: 'play', game: g.id, n: 5, tiles: word }).why, 'stale');
  assert.equal(send(first, { do: 'play', game: g.id, n: 0, tiles: word }).why, 'ok');
  assert.equal(room.view(second).tiles[0].turn, second);
  assert.equal(g.racks[first].length, 7);
  assert.equal(send(second, { do: 'swap', game: g.id, n: g.n, letters: '' }).why, 'ok');
  assert.equal(send(first, { do: 'swap', game: g.id, n: g.n, letters: g.racks[first][0] }).why, 'ok');
  assert.equal(send(second, { do: 'resign', game: g.id, n: g.n }).why, 'ok');
  // Resigning after only one word calls the game off.
  assert.equal(room.state.tiles.games.length, 0);

  send(a, { do: 'new', with: [b] });
  const h = room.state.tiles.games[0];
  h.plays = 2;
  h.racks = { [a]: 'e', [b]: 'q' };
  h.bag = '';
  h.board = '.'.repeat(84) + 'a' + '.'.repeat(84);
  h.turn = h.players.indexOf(a);
  assert.equal(send(a, { do: 'play', game: h.id, n: h.n, tiles: [{ at: 85, l: 'e' }] }).why, 'ok');
  assert.equal(h.over, true);
  assert.deepEqual([h.winners, h.scores[b]], [[a], -10]);
  const view = room.view(a);
  assert.deepEqual([view.players[0].tiles.stats.games, view.players[0].tiles.stats.wins, view.players[0].games.tiles.wins], [1, 1, 1]);

  // A removed player's games go with them, and a three-player game carries on.
  send(a, { do: 'new', with: [b, c] });
  send(a, { do: 'new', with: [b] });
  room.leaveTiles(b);
  assert.deepEqual(room.state.tiles.games.map((x) => [...x.players].sort()), [[a, c]]);
  assert.ok([a, c].includes(room.view(a).tiles[0].turn));
});

test('crosspatch: the computer player finds legal moves', () => {
  const words = ['at', 'cat', 'cats', 'act', 'ta'];
  const isWord = (w) => words.includes(w);
  const empty = '.'.repeat(169);
  const opening = evaluate(empty, pickMove(empty, 'tacsqqq', words, isWord, () => 0));
  assert.ok(opening.words.every((x) => isWord(x.w)));
  const board = [...empty].map((c, i) => opening.fresh.get(i) ?? c).join('');
  const next = evaluate(board, pickMove(board, 'atqqqqq', words, isWord, () => 0));
  assert.ok(next.words.every((x) => isWord(x.w)));
  assert.equal(pickMove(board, 'qqqqqqq', words, isWord, () => 0), null);
});
