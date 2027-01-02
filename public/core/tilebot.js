// Finds a move for a computer Crosspatch player.
import { SIZE, RACK, evaluate } from './tiles.js';

// Returns the tiles to place, or null. `aim` is the share of the best score on offer to
// go for: 1 always takes the best move, less leaves a person more of a chance.
export function pickMove(board, rack, words, isWord, random, aim = 0.65) {
  const empty = !/[a-z]/i.test(board);
  const checked = new Map();
  const known = (w) => checked.get(w) ?? checked.set(w, isWord(w)).get(w);
  const found = [];
  for (const down of [false, true]) {
    if (down && empty) break;
    for (let line = 0; line < SIZE; line++) {
      const cell = (line, i) => (down ? i * SIZE + line : line * SIZE + i);
      const letters = Array.from({ length: SIZE }, (_, i) => board[cell(line, i)]);
      const near = [line - 1, line, line + 1].some((l) => l >= 0 && l < SIZE && Array.from({ length: SIZE }, (_, i) => board[cell(l, i)]).some((c) => c !== '.'));
      if (empty ? line !== (SIZE - 1) / 2 : !near) continue;
      // Skip quickly past words these letters could never spell.
      const have = {};
      for (const c of [...rack, ...letters]) if (c !== '.') have[c.toLowerCase()] = (have[c.toLowerCase()] || 0) + 1;
      const blanks = have['?'] || 0;
      for (const w of words) {
        if (w.length > SIZE) continue;
        const need = {};
        let short = 0;
        for (const c of w) if ((need[c] = (need[c] || 0) + 1) > (have[c] || 0) && ++short > blanks) break;
        if (short > blanks) continue;
        for (let start = 0; start + w.length <= SIZE; start++) {
          if ((start && letters[start - 1] !== '.') || (start + w.length < SIZE && letters[start + w.length] !== '.')) continue;
          const left = [...rack];
          const tiles = [];
          let fits = true;
          for (let k = 0; fits && k < w.length; k++) {
            const there = letters[start + k];
            if (there !== '.') { fits = there.toLowerCase() === w[k]; continue; }
            let i = left.indexOf(w[k]);
            const blank = i < 0;
            if (blank) i = left.indexOf('?');
            if (i < 0) fits = false;
            else { left.splice(i, 1); tiles.push({ at: cell(line, start + k), l: w[k], blank }); }
          }
          if (!fits || !tiles.length || tiles.length > RACK) continue;
          const made = evaluate(board, tiles);
          if (!made.error && made.words.every((x) => known(x.w))) found.push({ tiles, pts: made.pts });
        }
      }
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => b.pts - a.pts);
  if (aim >= 1) return found[0].tiles;
  const from = Math.max(0, found.findIndex((m) => m.pts <= found[0].pts * aim));
  return found[from + Math.floor(random() * Math.min(12, found.length - from))].tiles;
}
