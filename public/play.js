// The board during a round: swiping, tapping and typing words. Built once per round, then patched.
import { touching, sizeOf, wordOn } from './core/board.js';

export function mountBoard(el, board, onWord, onPath) {
  const size = sizeOf(board);
  el.style.setProperty('--n', size);
  el.innerHTML = board.map((t) => `<span>${t === 'qu' ? 'Qu' : t.toUpperCase()}</span>`).join('') + '<svg viewBox="0 0 100 100" aria-hidden="true"><polyline/></svg>';
  const tiles = [...el.querySelectorAll('span')];
  const line = el.querySelector('polyline');
  let path = [], dragged = false, pointer = null, boxes = null, typed = '';

  const measure = () => {
    const b = el.getBoundingClientRect();
    boxes = tiles.map((t) => { const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2, px: ((r.left + r.width / 2 - b.left) / b.width) * 100, py: ((r.top + r.height / 2 - b.top) / b.height) * 100 }; });
  };
  const show = () => {
    if (!boxes) measure();
    tiles.forEach((t, i) => t.classList.toggle('on', path.includes(i)));
    line.setAttribute('points', path.map((i) => `${boxes[i].px},${boxes[i].py}`).join(' '));
    onPath(wordOn(board, path));
  };
  const set = (p) => { path = p; show(); };
  const submit = () => { const p = path; path = []; dragged = false; typed = ''; show(); if (p.length > 1) onWord(p); };
  // The first press is generous; while swiping only the middle of a cube counts, so diagonals work.
  const at = (x, y, reach) => boxes.findIndex((b) => Math.hypot(b.x - x, b.y - y) < b.r * reach);
  const step = (i) => {
    if (i < 0 || i === path.at(-1)) return;
    if (i === path.at(-2)) return set(path.slice(0, -1));
    if (!path.includes(i) && touching(path.at(-1), i, size)) set([...path, i]);
  };

  el.onpointerdown = (e) => {
    if (pointer !== null) return;
    e.preventDefault();
    measure();
    const i = at(e.clientX, e.clientY, 1.15);
    if (i < 0) return;
    pointer = e.pointerId;
    try { el.setPointerCapture(pointer); } catch { /* already gone */ }
    dragged = false;
    typed = '';
    if (path.length > 1 && i === path.at(-1)) { pointer = null; return submit(); }
    if (path.length && !path.includes(i) && touching(path.at(-1), i, size)) set([...path, i]);
    else set([i]);
  };
  el.onpointermove = (e) => {
    if (e.pointerId !== pointer) return;
    for (const p of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) {
      const before = path.length;
      step(at(p.clientX, p.clientY, 0.8));
      if (path.length !== before) dragged = true;
    }
  };
  el.onpointerup = (e) => { if (e.pointerId === pointer) { pointer = null; if (dragged) submit(); } };
  el.onpointercancel = (e) => { if (e.pointerId === pointer) { pointer = null; set([]); } };

  const pathFor = (word) => {
    const walk = (rest, p) => {
      if (!rest) return p;
      for (let i = 0; i < board.length; i++) {
        if (p.includes(i) || (p.length && !touching(p.at(-1), i, size))) continue;
        const t = rest === 'q' ? board[i][0] : board[i];
        if (rest.startsWith(t)) { const r = walk(rest.slice(t.length), [...p, i]); if (r) return r; }
      }
      return null;
    };
    return walk(word, []);
  };
  const key = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' && path.length) { e.preventDefault(); return submit(); }
    if (e.key === 'Escape') { typed = ''; return set([]); }
    if (e.key === 'Backspace') typed = typed.slice(0, -1);
    else if (/^[a-z]$/i.test(e.key)) { const next = typed + e.key.toLowerCase(); if (!pathFor(next)) return; typed = next; } else return;
    e.preventDefault();
    set(typed ? pathFor(typed) : []);
  };
  addEventListener('keydown', key);
  return { stop() { removeEventListener('keydown', key); path = []; el.onpointerdown = el.onpointermove = el.onpointerup = el.onpointercancel = null; } };
}
