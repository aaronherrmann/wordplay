// The daily seven-letter puzzle. Pure functions; room.js keeps the day's puzzle and who found what.
export const MIN = 4;
const TARGET = [20, 60]; // everyday words a good puzzle holds
const ZONE = 'America/New_York'; // a new puzzle starts at midnight here

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (ms) => dayFormat.format(ms);

export const isPangram = (word, letters) => [...letters].every((c) => word.includes(c));
export const honeyPoints = (word, letters) => (word.length === MIN ? 1 : word.length) + (isPangram(word, letters) ? 7 : 0);
export const fits = (word, letters, center) => word.includes(center) && [...word].every((c) => letters.includes(c));
const answers = (list, letters, center) =>
  (list.text.match(new RegExp(`^[${letters}]{${MIN},}$`, 'gm')) || []).filter((w) => w.includes(center));

const seeds = new WeakMap(); // word list: its words with exactly seven different letters
function seedsOf(list) {
  // No "s", which would fill a puzzle with plurals.
  if (!seeds.has(list)) seeds.set(list, list.text.split('\n').filter((w) => w.length >= 7 && !w.includes('s') && new Set(w).size === 7));
  return seeds.get(list);
}

// Built around a word that uses all seven letters, so there is always one to find.
export function makePuzzle(common, random = Math.random) {
  const pool = seedsOf(common);
  let best = null;
  for (let tries = 0; tries < 40; tries++) {
    const letters = [...new Set(pool[Math.floor(random() * pool.length)])];
    const center = letters[Math.floor(random() * 7)];
    const outer = letters.filter((c) => c !== center).sort().join('');
    const all = center + outer;
    const words = answers(common, all, center);
    const off = Math.max(TARGET[0] - words.length, words.length - TARGET[1], 0);
    if (!best || off < best.off) best = { off, letters: all, center, common: words };
    if (!off) break;
  }
  const { letters, center, common: words } = best;
  return { letters, center, common: words, goal: words.reduce((n, w) => n + honeyPoints(w, letters), 0) };
}

export const RANKS = [[0, 'Warming up'], [0.1, 'Buzzing'], [0.3, 'Sweet'], [0.55, 'Golden'], [0.75, 'Honey master']];
export const rankOf = (score, goal) => RANKS.filter(([at]) => score >= Math.ceil(at * goal)).at(-1)[1];

export const newHoneyStats = () => ({ days: 0, rounds: 0, wins: 0, words: 0, points: 0, best: 0, pangrams: 0, masters: 0 });
export const HONEY_BADGES = [
  { id: 'comb', name: 'Full comb', how: 'Use all seven letters in one word', got: (s) => s.pangrams >= 1 },
  { id: 'master', name: 'Honey master', how: 'Reach the top rank on a daily puzzle', got: (s) => s.masters >= 1 },
  { id: 'week', name: 'Seven days', how: 'Play 7 daily puzzles', got: (s) => s.days >= 7 },
  { id: 'jar', name: 'Full jar', how: 'Score 1,000 points in all', got: (s) => s.points >= 1000 },
];
export const honeyEarned = (stats) => HONEY_BADGES.filter((b) => b.got(stats)).map((b) => b.id);

export const scoreOf = (words, letters) => words.reduce((n, w) => n + honeyPoints(w, letters), 0);

// A player's stats with one day's words added. Wins are decided when the day closes.
export function addDay(stats = newHoneyStats(), words, puzzle) {
  if (!words.length) return stats;
  const score = scoreOf(words, puzzle.letters);
  return {
    ...stats,
    days: stats.days + 1,
    wins: stats.wins,
    words: stats.words + words.length,
    points: stats.points + score,
    best: Math.max(stats.best, score),
    pangrams: stats.pangrams + words.filter((w) => isPangram(w, puzzle.letters)).length,
    masters: stats.masters + (rankOf(score, puzzle.goal) === RANKS.at(-1)[1] ? 1 : 0),
  };
}

// A timed round counts toward the same totals, but not toward days played or the daily top rank.
export function addHoneyRound(stats = newHoneyStats(), words, letters) {
  if (!words.length) return stats;
  const score = scoreOf(words, letters);
  return {
    ...stats,
    rounds: (stats.rounds || 0) + 1,
    words: stats.words + words.length,
    points: stats.points + score,
    best: Math.max(stats.best, score),
    pangrams: stats.pangrams + words.filter((w) => isPangram(w, letters)).length,
  };
}
