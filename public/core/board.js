// Boards are arrays of tile strings, row by row. A tile is one letter, or "qu".
const DICE = {
  4: 'AAEEGN ABBJOO ACHOPS AFFKPS AOOTTW CIMOTU DEILRX DELRVY DISTTY EEGHNW EEINSU EHRTVW EIOSST ELRTTY HIMNUQ HLNNRZ',
  5: 'AAAFRS AAEEEE AAFIRS ADENNN AEEEEM AEEGMU AEGMNN AFIRSY BJKQXZ CCNSTW CEIILT CEILPT CEIPST DDLNOR DHHLOR DHHNOT DHLNOR EIIITT EMOTTT ENSSSU FIPRSY GORRVW HIPRRY NOOTUW OOOTTU',
};

export function rollBoard(size, random = Math.random) {
  const dice = DICE[size].split(' ');
  for (let i = dice.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [dice[i], dice[j]] = [dice[j], dice[i]];
  }
  return dice.map((d) => d[Math.floor(random() * 6)].toLowerCase().replace('q', 'qu'));
}

export const sizeOf = (board) => Math.sqrt(board.length);

export function touching(a, b, size) {
  const dx = Math.abs((a % size) - (b % size));
  const dy = Math.abs(Math.floor(a / size) - Math.floor(b / size));
  return a !== b && dx <= 1 && dy <= 1;
}

export function isPath(board, path) {
  const size = sizeOf(board);
  return Array.isArray(path) && path.length > 0 && path.length <= board.length &&
    path.every((i) => Number.isInteger(i) && i >= 0 && i < board.length) &&
    new Set(path).size === path.length &&
    path.every((i, n) => n === 0 || touching(path[n - 1], i, size));
}

export const wordOn = (board, path) => path.map((i) => board[i]).join('');

// Every word on the board that is in the word list, with one path for each.
export function solve(board, list, minLength = 3) {
  const size = sizeOf(board);
  const near = board.map((_, i) => board.map((_, j) => j).filter((j) => touching(i, j, size)));
  const found = new Map();
  const used = new Set();
  const path = [];
  const walk = (i, prefix) => {
    const word = prefix + board[i];
    const hit = list.find(word);
    if (!hit) return;
    used.add(i);
    path.push(i);
    if (hit === 2 && word.length >= minLength && !found.has(word)) found.set(word, [...path]);
    for (const j of near[i]) if (!used.has(j)) walk(j, word);
    path.pop();
    used.delete(i);
  };
  board.forEach((_, i) => walk(i, ''));
  return found;
}
