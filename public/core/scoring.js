export function points(word) {
  const n = word.length;
  return n < 3 ? 0 : n < 5 ? 1 : n === 5 ? 2 : n === 6 ? 3 : n === 7 ? 5 : 11;
}

// entries: {playerId: [word, ...]}. Returns {playerId: {total, words: [{w, status, pts}]}}.
// status: "ok", "shared" (found by someone else and cancelled) or "no" (not in the dictionary).
export function scoreRound(entries, dictionary, { cancelShared }) {
  const count = {};
  for (const list of Object.values(entries)) for (const w of list) count[w] = (count[w] || 0) + 1;
  const out = {};
  for (const [id, list] of Object.entries(entries)) {
    const words = list.map((w) => {
      const status = !dictionary.has(w) ? 'no' : cancelShared && count[w] > 1 ? 'shared' : 'ok';
      return { w, status, pts: status === 'ok' ? points(w) : 0 };
    });
    words.sort((a, b) => b.pts - a.pts || b.w.length - a.w.length || (a.w < b.w ? -1 : 1));
    out[id] = { total: words.reduce((sum, x) => sum + x.pts, 0), words };
  }
  return out;
}
