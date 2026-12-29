// Lasting player and group stats. Pure functions, so solo modes can use them too.
export const BIG = 6; // letters that make a word worth celebrating

export const newStats = () => ({ rounds: 0, words: 0, big: 0, longest: '', best: 0, streak: 0, bestStreak: 0 });

export const ACHIEVEMENTS = [
  { id: 'first-win', name: 'First win', how: 'Win a round', got: (s) => s.wins >= 1 },
  { id: 'seven', name: 'Big word', how: 'Find a 7-letter word', got: (s) => s.longest.length >= 7 },
  { id: 'round20', name: 'Big round', how: 'Score 20 points in one round', got: (s) => s.best >= 20 },
  { id: 'streak3', name: 'Hat trick', how: 'Win 3 rounds in a row', got: (s) => s.bestStreak >= 3 },
  { id: 'ten', name: 'Regular', how: 'Play 10 rounds', got: (s) => s.rounds >= 10 },
  { id: 'eight', name: 'Giant', how: 'Find an 8-letter word', got: (s) => s.longest.length >= 8 },
  { id: 'big25', name: 'Long hauler', how: 'Find 25 words of 6 or more letters', got: (s) => s.big >= 25 },
  { id: 'words250', name: 'Word hoard', how: 'Find 250 words', got: (s) => s.words >= 250 },
];
export const earned = (stats, wins) => ACHIEVEMENTS.filter((a) => a.got({ ...stats, wins })).map((a) => a.id);

const longer = (a, b) => (b.length > a.length ? b : a);
const found = (result) => result.words.filter((x) => x.status !== 'no').map((x) => x.w);

// One player's stats after a round. `result` is their entry from scoreRound().
export function addRound(stats = newStats(), result, won) {
  if (!result?.words.length) return stats;
  const words = found(result);
  const streak = won ? stats.streak + 1 : 0;
  return {
    rounds: stats.rounds + 1,
    words: stats.words + words.length,
    big: stats.big + words.filter((w) => w.length >= BIG).length,
    longest: words.reduce(longer, stats.longest),
    best: Math.max(stats.best, result.total),
    streak,
    bestStreak: Math.max(stats.bestStreak, streak),
  };
}

// The group's records after a round. Kept apart from players, so they outlast anyone removed.
export function addRecords(records = { rounds: 0, words: 0, longest: null, best: null }, scores, players) {
  const out = { ...records };
  if (!Object.values(scores).some((r) => r.words.length)) return out;
  out.rounds++;
  for (const [id, result] of Object.entries(scores)) {
    const name = players[id]?.name;
    if (!name) continue;
    const words = found(result);
    out.words += words.length;
    const w = words.reduce(longer, '');
    if (w.length > (out.longest?.w.length || 0)) out.longest = { w, name };
    if (result.total > (out.best?.points || 0)) out.best = { points: result.total, name };
  }
  return out;
}
