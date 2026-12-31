// The daily five-letter word. Pure functions; room.js keeps the day's word and everyone's guesses.
export const LENGTH = 5;
export const TRIES = 6;

// One mark for each letter: "hit" right place, "near" elsewhere in the word, "miss" not there.
export function markGuess(guess, answer) {
  const marks = [...guess].map((c, i) => (c === answer[i] ? 'hit' : 'miss'));
  const spare = [...answer].filter((_, i) => marks[i] !== 'hit');
  [...guess].forEach((c, i) => {
    const at = spare.indexOf(c);
    if (marks[i] === 'hit' || at < 0) return;
    marks[i] = 'near';
    spare.splice(at, 1);
  });
  return marks;
}

const pools = new WeakMap();
function poolOf(list) {
  // Plain plurals make dull answers. Words like "glass" stay.
  if (!pools.has(list)) pools.set(list, list.text.split('\n').filter((w) => w.length === LENGTH && !/[^s]s$/.test(w)));
  return pools.get(list);
}
// An everyday word the group has not removed or had recently.
export function pickAnswer(common, dictionary, used, random = Math.random) {
  const pool = poolOf(common).filter((w) => dictionary.has(w) && !used.includes(w));
  return pool[Math.floor(random() * pool.length)];
}

export const solvedIn = (guesses, answer) => (guesses.at(-1) === answer ? guesses.length : 0);
export const finished = (guesses, answer) => guesses.length >= TRIES || solvedIn(guesses, answer) > 0;
export const fivePoints = (guesses, answer) => (solvedIn(guesses, answer) ? TRIES + 1 - guesses.length : 0);

export const newFiveStats = () => ({ days: 0, rounds: 0, wins: 0, solved: 0, points: 0, streak: 0, bestStreak: 0, fastest: 0, last: '' });
export const FIVE_BADGES = [
  { id: 'first', name: 'Cracked it', how: 'Solve a word', got: (s) => s.solved >= 1 },
  { id: 'two', name: 'Mind reader', how: 'Solve one in 2 guesses or fewer', got: (s) => s.fastest > 0 && s.fastest <= 2 },
  { id: 'week', name: 'Perfect week', how: 'Solve 7 days in a row', got: (s) => s.bestStreak >= 7 },
  { id: 'thirty', name: 'Thirty solved', how: 'Solve 30 words', got: (s) => s.solved >= 30 },
];
export const fiveEarned = (stats) => FIVE_BADGES.filter((b) => b.got(stats)).map((b) => b.id);

const dayBefore = (day) => new Date(Date.parse(day + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);

// A player's stats with one day added. Wins are decided when the day closes.
export function addFive(stats = newFiveStats(), guesses, answer, day) {
  if (!guesses.length) return stats;
  const n = solvedIn(guesses, answer);
  const streak = n ? (stats.last === dayBefore(day) ? stats.streak + 1 : 1) : 0;
  return {
    ...stats,
    days: stats.days + 1,
    wins: stats.wins,
    solved: stats.solved + (n ? 1 : 0),
    points: stats.points + fivePoints(guesses, answer),
    streak,
    bestStreak: Math.max(stats.bestStreak, streak),
    fastest: n && (!stats.fastest || n < stats.fastest) ? n : stats.fastest,
    last: n ? day : stats.last,
  };
}

// A timed round counts toward the same totals, but leaves days and the daily streak alone.
export function addFiveRound(stats = newFiveStats(), guesses, answer) {
  if (!guesses.length) return stats;
  const n = solvedIn(guesses, answer);
  return {
    ...stats,
    rounds: (stats.rounds || 0) + 1,
    solved: stats.solved + (n ? 1 : 0),
    points: stats.points + fivePoints(guesses, answer),
    fastest: n && (!stats.fastest || n < stats.fastest) ? n : stats.fastest,
  };
}
