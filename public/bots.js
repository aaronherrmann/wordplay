// The computer players in practice mode. Each one sees only what a person in its seat would.
import { solve } from './core/board.js';
import { fits, MIN } from './core/honeycomb.js';
import { markGuess, LENGTH, TRIES } from './core/five.js';
import { pickMove } from './core/tilebot.js';

const pick = (list) => list[Math.floor(Math.random() * list.length)];

// `wait` stretches the time between words or guesses, `longest` caps word length, `lean`
// above zero favors longer words, `rare` also plays unusual words in Word Cubes, `sharp` picks the most telling Five Letters guess, and
// `aim` is the share of the best Crosspatch score to go for.
export const LEVELS = {
  easy: { wait: 0.9, longest: 6, lean: 0, rare: false, sharp: false, aim: 0.65 },
  medium: { wait: 0.5, longest: 8, lean: 1, rare: false, sharp: false, aim: 0.9 },
  hard: { wait: 0.28, longest: 15, lean: 2, rare: true, sharp: true, aim: 1 },
};
export const PACE = 8500; // milliseconds, the same for every computer player

// Takes one word out of the list, longer ones more often when `lean` is above zero.
function draw(words, lean) {
  const weigh = (w) => (w.length - 2) ** lean;
  let left = Math.random() * words.reduce((n, w) => n + weigh(w), 0);
  let i = 0;
  while (i < words.length - 1 && (left -= weigh(words[i])) > 0) i++;
  return words.splice(i, 1)[0];
}

// The word whose letters are most shared with the other words still possible.
function sharpest(words) {
  const count = {};
  for (const w of words) for (const c of new Set(w)) count[c] = (count[c] || 0) + 1;
  const worth = (w) => [...new Set(w)].reduce((n, c) => n + count[c], 0);
  return words.reduce((a, b) => (worth(b) > worth(a) ? b : a));
}

// `people` are the seats that are not computers. `send` delivers a bot's message to the room.
export function makeBot({ seat = 0, seats = 1, pace = PACE, common, dictionary, isComputer, send }) {
  const everyday = common.text.split('\n').filter(Boolean);
  const five = everyday.filter((w) => w.length === LENGTH);
  let twos = null; // two-letter words, which the everyday list does not carry
  let view = null;
  let round = 0;
  let timers = [];
  let queue = []; // words still to come this round
  const thinking = new Set(); // Crosspatch turns already scheduled
  const later = (ms, f) => timers.push(setTimeout(f, ms));
  const schedule = (ms, message) => {
    queue.push(message);
    later(ms, () => { const i = queue.indexOf(message); if (i >= 0) send(...queue.splice(i, 1)); });
  };
  const peopleDone = () => view.players.filter((p) => !isComputer(p.id)).every((p) => view.round.done[p.id]);
  const inRound = (n) => view.phase === 'playing' && view.rounds === n;
  const level = () => LEVELS[view.settings.level] || LEVELS.medium;

  function cubes(r, n) {
    const { wait, longest, lean, rare } = level();
    const paths = solve(r.board, rare ? dictionary.base : common, r.minLength);
    // Each computer player hunts in its own share of the board, so that they do not
    // wipe out each other's scores by finding the same words.
    const words = [...paths.keys()].filter((w, i) => i % seats === seat && w.length <= longest && dictionary.has(w));
    for (let at = 2500 + Math.random() * pace * wait; at < r.endsAt - view.now && words.length; at += pace * wait * (0.4 + Math.random() * 1.2)) {
      schedule(at, { t: 'word', n: 0, round: n, path: paths.get(draw(words, lean)) });
    }
  }
  function honeycomb(r, n) {
    const { wait, longest, lean } = level();
    const words = everyday.filter((w) => w.length >= MIN && w.length <= longest + 1 && fits(w, r.letters, r.center));
    for (let at = 3000 + Math.random() * pace * wait; at < r.endsAt - view.now && words.length; at += pace * wait * (0.6 + Math.random() * 1.4)) {
      schedule(at, { t: 'rword', round: n, word: draw(words, lean) });
    }
  }
  // Guesses like a person: an everyday word that agrees with every color so far.
  function fiveGuess(n) {
    if (!inRound(n)) return;
    const { rows, solved } = view.round;
    if (solved || rows.length >= TRIES) return;
    const { sharp, wait } = level();
    const could = five.filter((w) => rows.every((row) => row.w !== w && markGuess(row.w, w).join() === row.marks.join()));
    if (could.length) send({ t: 'rword', round: n, word: sharp ? sharpest(could) : pick(could) });
    // The others still get all their guesses, just quickly once nobody is waiting on them.
    later(peopleDone() ? 900 : pace * wait * (0.8 + Math.random()), () => fiveGuess(n));
  }

  function crosspatch(g) {
    const isWord = (w) => dictionary.has(w);
    const az = 'abcdefghijklmnopqrstuvwxyz';
    twos ||= [...az].flatMap((a) => [...az].map((b) => a + b));
    const { aim } = level();
    const move = pickMove(g.board, g.rack, [...twos, ...everyday], isWord, Math.random, aim);
    const base = { t: 'tiles', game: g.id, n: g.n };
    if (move) send({ ...base, do: 'play', tiles: move });
    else send({ ...base, do: 'swap', letters: g.bag >= g.rack.length ? g.rack : '' });
  }

  return (v) => {
    if (v.t !== 'state') return;
    view = v;
    for (const g of v.tiles || []) {
      const key = `${g.id}:${g.n}:${g.updated}`;
      if (g.over || g.turn !== v.you || thinking.has(key)) continue;
      thinking.add(key);
      // Not on the round's timers: a new round must not cancel a turn.
      setTimeout(() => crosspatch(g), 900 + Math.random() * 900);
    }
    if (v.phase !== 'playing') return;
    const r = v.round;
    if (round !== v.rounds) {
      round = v.rounds;
      timers.forEach(clearTimeout);
      timers = [];
      queue = [];
      if (r.game === 'cubes') cubes(r, round);
      else if (r.game === 'honeycomb') honeycomb(r, round);
      else later(pace * level().wait * (0.8 + Math.random()), () => fiveGuess(round));
    }
    // If the people finish early, play out the rest of the round at once, so it is still a fair fight.
    if (r.game !== 'five' && peopleDone() && !r.done[v.you]) {
      for (const message of queue.splice(0)) send(message);
      send({ t: 'done', on: true });
    }
  };
}
