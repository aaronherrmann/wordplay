// The games on the site, and the leaderboard across them.
// A new game adds itself here and reports {wins, points, rounds, badges} for each player in view().
export const GAMES = [
  { id: 'cubes', name: 'Word Cubes', blurb: 'Everyone races on the same letter cubes.' },
  { id: 'five', name: 'Five Letters', blurb: 'Six tries. Daily word or timed race.' },
  { id: 'honeycomb', name: 'Honeycomb', blurb: 'Seven letters. Daily puzzle or timed race.' },
  { id: 'tiles', name: 'Crosspatch', blurb: 'Crossing words on a shared board. Take turns over days.' },
];

// Points are not comparable between games, so the overall order is wins, then badges.
export function standings(players) {
  const total = (p, k) => Object.values(p.games).reduce((n, g) => n + g[k], 0);
  return players
    .map((p) => ({ id: p.id, name: p.name, wins: total(p, 'wins'), badges: total(p, 'badges'), rounds: total(p, 'rounds') }))
    .sort((a, b) => b.wins - a.wins || b.badges - a.badges || a.name.localeCompare(b.name));
}
