// Crosspatch: take turns building crossing words on a shared board, over hours or days.
// Pure rules. A game is plain data, so it can be saved with the group.
// The board is a 169-character string: '.' is empty, and an upper-case letter is a blank tile.

export const SIZE = 13;
export const RACK = 7;
export const CENTER = 84;
export const SWEEP = 35; // extra for using all seven tiles at once
const SCORELESS_END = 6; // turns in a row with no points, and the game stops
export const MAX_SEATS = 4;

export const VALUES = { a: 1, b: 4, c: 3, d: 2, e: 1, f: 4, g: 3, h: 3, i: 1, j: 9, k: 5, l: 2, m: 3, n: 1, o: 1, p: 3, q: 10, r: 1, s: 1, t: 1, u: 2, v: 5, w: 4, x: 8, y: 4, z: 9, '?': 0 };
const COUNTS = { a: 9, b: 2, c: 2, d: 5, e: 13, f: 2, g: 3, h: 4, i: 8, j: 1, k: 1, l: 4, m: 2, n: 6, o: 8, p: 2, q: 1, r: 6, s: 5, t: 7, u: 4, v: 2, w: 2, x: 1, y: 2, z: 1, '?': 2 };

// One corner of the board, mirrored into the other three.
const CORNERS = {
  '3W': [[0, 2], [2, 0]],
  '2W': [[1, 5], [5, 1], [3, 3]],
  '3L': [[0, 6], [6, 0], [2, 4], [4, 2]],
  '2L': [[1, 1], [4, 4], [3, 6], [6, 3], [5, 5]],
};
export const BONUS = {};
for (const [kind, spots] of Object.entries(CORNERS)) {
  for (const [r, c] of spots) {
    for (const y of [r, SIZE - 1 - r]) for (const x of [c, SIZE - 1 - c]) BONUS[y * SIZE + x] = kind;
  }
}

const shuffle = (list, random) => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

export function newGame(id, seats, random, now) {
  const bag = shuffle([...Object.entries(COUNTS).flatMap(([l, n]) => Array(n).fill(l))], random);
  const players = shuffle([...seats], random);
  return {
    id, players, out: [], turn: 0, n: 0, board: '.'.repeat(SIZE * SIZE),
    racks: Object.fromEntries(players.map((p) => [p, bag.splice(0, RACK).join('')])),
    scores: Object.fromEntries(players.map((p) => [p, 0])),
    bag: bag.join(''), log: [], plays: 0, scoreless: 0, over: false, winners: [], started: now, updated: now,
  };
}

// The words a set of newly placed tiles [{at, l, blank}] makes, and what they score.
// Does not look anything up in a dictionary.
export function evaluate(board, tiles) {
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > RACK) return { error: 'empty' };
  const fresh = new Map();
  for (const t of tiles) {
    if (!Number.isInteger(t?.at) || t.at < 0 || t.at >= SIZE * SIZE || !/^[a-z]$/.test(t.l)) return { error: 'bad' };
    if (board[t.at] !== '.' || fresh.has(t.at)) return { error: 'bad' };
    fresh.set(t.at, t.blank ? t.l.toUpperCase() : t.l);
  }
  const at = (y, x) => (y < 0 || x < 0 || y >= SIZE || x >= SIZE ? null : fresh.get(y * SIZE + x) ?? (board[y * SIZE + x] === '.' ? null : board[y * SIZE + x]));
  const spots = [...fresh.keys()].sort((a, b) => a - b).map((i) => [Math.floor(i / SIZE), i % SIZE]);
  const across = spots.every(([y]) => y === spots[0][0]);
  const down = spots.every(([, x]) => x === spots[0][1]);
  if (!across && !down) return { error: 'line' };
  const [first, last] = [spots[0], spots[spots.length - 1]];
  for (let y = first[0], x = first[1]; y <= last[0] && x <= last[1]; across ? x++ : y++) {
    if (at(y, x) === null) return { error: 'gap' };
  }
  const empty = !/[a-z]/i.test(board);
  if (empty) {
    if (!fresh.has(CENTER)) return { error: 'center' };
    if (fresh.size < 2) return { error: 'short' };
  } else if (!spots.some(([y, x]) => [[y - 1, x], [y + 1, x], [y, x - 1], [y, x + 1]].some(([a, b]) => a >= 0 && b >= 0 && a < SIZE && b < SIZE && board[a * SIZE + b] !== '.'))) {
    return { error: 'apart' };
  }

  const read = (y, x, dy, dx) => {
    while (at(y - dy, x - dx) !== null) { y -= dy; x -= dx; }
    let w = '', sum = 0, times = 1;
    for (; at(y, x) !== null; y += dy, x += dx) {
      const c = at(y, x);
      const i = y * SIZE + x;
      let value = c === c.toLowerCase() ? VALUES[c] : 0;
      // Bonus squares count only on the turn they are covered.
      const bonus = fresh.has(i) ? BONUS[i] : null;
      if (bonus === '2L') value *= 2;
      if (bonus === '3L') value *= 3;
      if (bonus === '2W') times *= 2;
      if (bonus === '3W') times *= 3;
      w += c.toLowerCase();
      sum += value;
    }
    return { w, pts: sum * times };
  };
  const words = [];
  const add = (x) => { if (x.w.length > 1) words.push(x); };
  // The line the tiles lie along (either, for a single tile), then each crossing word.
  if (fresh.size === 1) {
    add(read(...first, 0, 1));
    add(read(...first, 1, 0));
  } else {
    add(read(...first, across ? 0 : 1, across ? 1 : 0));
    for (const s of spots) add(read(...s, across ? 1 : 0, across ? 0 : 1));
  }
  if (!words.length) return { error: 'short' };
  const sweep = fresh.size === RACK;
  return { words, sweep, pts: words.reduce((n, x) => n + x.pts, sweep ? SWEEP : 0), fresh };
}

const active = (g) => g.players.filter((p) => !g.out.includes(p));
export const turnOf = (g) => (g.over ? null : g.players[g.turn]);
const advance = (g) => {
  do g.turn = (g.turn + 1) % g.players.length; while (g.out.includes(g.players[g.turn]));
};
const record = (g, entry, now) => {
  g.log = [...g.log, entry].slice(-12);
  g.n++;
  g.updated = now;
};
const rackValue = (rack) => [...rack].reduce((n, l) => n + VALUES[l], 0);

function finish(g, outBy) {
  let bonus = 0;
  for (const p of active(g)) {
    if (p === outBy) continue;
    const left = rackValue(g.racks[p]);
    g.scores[p] -= left;
    bonus += left;
  }
  if (outBy) g.scores[outBy] += bonus;
  g.over = true;
  const top = Math.max(...active(g).map((p) => g.scores[p]));
  g.winners = active(g).filter((p) => g.scores[p] === top);
}

// Removes the tiles used from a rack, or returns null if they are not all there.
function take(rack, letters) {
  const left = [...rack];
  for (const l of letters) {
    const i = left.indexOf(l);
    if (i < 0) return null;
    left.splice(i, 1);
  }
  return left.join('');
}

export function play(g, id, tiles, isWord, now) {
  if (turnOf(g) !== id) return { error: 'turn' };
  const made = evaluate(g.board, tiles);
  if (made.error) return made;
  const left = take(g.racks[id], tiles.map((t) => (t.blank ? '?' : t.l)));
  if (left === null) return { error: 'rack' };
  const unknown = made.words.filter((x) => !isWord(x.w)).map((x) => x.w);
  if (unknown.length) return { error: 'word', unknown };
  g.board = [...g.board].map((c, i) => made.fresh.get(i) ?? c).join('');
  const draw = g.bag.slice(0, RACK - left.length);
  g.bag = g.bag.slice(draw.length);
  g.racks[id] = left + draw;
  g.scores[id] += made.pts;
  g.plays++;
  g.scoreless = made.pts ? 0 : g.scoreless + 1;
  record(g, { by: id, kind: 'play', words: made.words.map((x) => x.w), pts: made.pts, at: [...made.fresh.keys()], sweep: made.sweep }, now);
  if (!g.racks[id]) finish(g, id);
  else if (g.scoreless >= SCORELESS_END) finish(g);
  else advance(g);
  return { pts: made.pts, words: made.words.map((x) => x.w), sweep: made.sweep };
}

// Swaps tiles for new ones, or passes when `letters` is empty.
export function swap(g, id, letters, random, now) {
  if (turnOf(g) !== id) return { error: 'turn' };
  const out = [...String(letters || '')].slice(0, RACK);
  if (out.length) {
    const left = take(g.racks[id], out);
    if (left === null) return { error: 'rack' };
    if (g.bag.length < out.length) return { error: 'bag' };
    const draw = g.bag.slice(0, out.length);
    g.bag = shuffle([...g.bag.slice(out.length), ...out], random).join('');
    g.racks[id] = left + draw;
  }
  g.scoreless++;
  record(g, { by: id, kind: out.length ? 'swap' : 'pass', count: out.length }, now);
  if (g.scoreless >= SCORELESS_END) finish(g);
  else advance(g);
  return {};
}

// Returns {cancelled: true} if too little was played for the game to count.
export function resign(g, id, now) {
  if (g.over || !active(g).includes(id)) return { error: 'turn' };
  if (active(g).length === 2 && g.plays < 2) return { cancelled: true };
  const mine = turnOf(g) === id;
  g.out = [...g.out, id];
  g.bag += g.racks[id];
  g.racks[id] = '';
  record(g, { by: id, kind: 'resign' }, now);
  const left = active(g);
  if (left.length === 1) {
    g.over = true;
    g.winners = left;
  } else if (mine) advance(g);
  return {};
}

export const newTileStats = () => ({ games: 0, wins: 0, points: 0, best: 0, sweeps: 0 });
export const TILE_BADGES = [
  { id: 'played', name: 'Patched up', how: 'Finish a game', got: (s) => s.games >= 1 },
  { id: 'won', name: 'Quilt master', how: 'Win a game', got: (s) => s.wins >= 1 },
  { id: 'forty', name: 'Big turn', how: 'Score 40 in one turn', got: (s) => s.best >= 40 },
  { id: 'sweep', name: 'Clean sweep', how: 'Use all seven tiles at once', got: (s) => s.sweeps >= 1 },
];
export const tileEarned = (stats) => TILE_BADGES.filter((b) => b.got(stats)).map((b) => b.id);
