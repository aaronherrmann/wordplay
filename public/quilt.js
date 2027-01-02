// The Crosspatch screens: your games, and one board. The server holds each game.
import { SIZE, BONUS, CENTER, VALUES, MAX_SEATS, SWEEP, evaluate, TILE_BADGES } from './core/tiles.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const BLANK_UI = () => ({ key: '', placed: [], picked: null, blankAt: null, swapping: null, order: null, sure: false });

let open = null; // the game on screen, or null for the list
let ui = BLANK_UI();
let said = ''; // the server's answer to the last move
let opponents = new Set();

export function tileReset() {
  open = null;
  ui = BLANK_UI();
  said = '';
  opponents = new Set();
}

export const tileWaiting = (s) => s.tiles.filter((g) => !g.over && g.turn === s.you).length;

const WHY = {
  turn: 'It isn’t your turn.', stale: 'The board changed. Have another look.', gone: 'That game is over.',
  line: 'Put your tiles in one row or one column.', gap: 'Your tiles can’t leave a gap.', center: 'The first word has to cover the star.',
  short: 'Words need at least two letters.', apart: 'Your tiles must touch the words already there.', bag: 'There aren’t enough tiles left to swap.',
  rack: 'Those tiles aren’t in your rack.', seats: `Pick one to ${MAX_SEATS - 1} other players.`, many: 'Too many games are going. Finish one first.',
};

export function tileReceive(m) {
  if (m.why === 'ok') {
    said = m.cancelled ? 'Game called off. It doesn’t count.' : m.words?.length ? `${m.words.join(', ').toUpperCase()} for ${plural(m.pts, 'point')}${m.sweep ? ', with the clean sweep!' : ''}` : '';
    if (m.made) { open = m.game; opponents = new Set(); }
    if (m.cancelled) open = null;
  } else if (m.why === 'word') {
    said = `Not in your group’s dictionary: ${m.unknown.join(', ').toUpperCase()}`;
  } else said = WHY[m.why] || 'That didn’t work.';
}

let ctx = null;
const nameOf = (id) => (id === ctx.s.you ? 'You' : ctx.s.players.find((p) => p.id === id)?.name || 'Someone');
const current = (s) => s.tiles.find((g) => g.id === open);

function lastMove(g) {
  const x = g.log.at(-1);
  if (!x) return g.turn === ctx.s.you ? 'You make the first move.' : `${nameOf(g.turn)} makes the first move.`;
  const who = nameOf(x.by);
  if (x.kind === 'play') return `${who} played ${x.words.join(', ').toUpperCase()} for ${x.pts}.`;
  if (x.kind === 'swap') return `${who} swapped ${plural(x.count, 'tile')}.`;
  if (x.kind === 'resign') return `${who} resigned.`;
  return `${who} passed.`;
}
const status = (g) => (g.over
  ? g.winners.length > 1 ? `Tied: ${g.winners.map(nameOf).join(' and ')}` : g.winners[0] === ctx.s.you ? 'You won' : `${nameOf(g.winners[0])} won`
  : g.turn === ctx.s.you ? 'Your turn' : `Waiting for ${nameOf(g.turn)}`);
const scoreLine = (g) => g.players.map((p) => `<span class="${p === g.turn ? 'now' : ''}${g.out.includes(p) ? ' out' : ''}">${esc(nameOf(p))} <b>${g.scores[p]}</b></span>`).join('');

function list(app) {
  const { s, join, level } = ctx;
  const others = s.players.filter((p) => p.id !== s.you);
  const row = (g) => `<li><button data-do="t-open" data-id="${g.id}" class="${!g.over && g.turn === s.you ? 'mine-turn' : ''}"><b>${esc(status(g))}</b><small>${g.players.map((p) => `${esc(nameOf(p))} ${g.scores[p]}`).join(', ')}</small><small>${esc(lastMove(g))}</small></button></li>`;
  const section = (title, games) => (games.length ? `<section class="card"><h2>${title}</h2><ul class="groups">${games.map(row).join('')}</ul></section>` : '');
  const live = s.tiles.filter((g) => !g.over);
  app.innerHTML = `
    <div class="row between"><h1>Crosspatch</h1><button class="quiet" data-do="games">All games</button></div>
    ${join}
    ${said ? `<p class="said" role="status">${esc(said)}</p>` : ''}
    ${section('Your turn', live.filter((g) => g.turn === s.you))}
    ${section('Their turn', live.filter((g) => g.turn !== s.you))}
    ${level}
    <section class="card"><h2>New game</h2>${others.length ? `<p class="note">Pick up to ${MAX_SEATS - 1} players. Take your turns whenever you like.</p>
      <div class="chips">${others.map((p) => `<button class="${opponents.has(p.id) ? 'chosen' : ''}" aria-pressed="${opponents.has(p.id)}" data-do="t-who" data-id="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>
      <button class="go" data-do="t-new" ${opponents.size ? '' : 'disabled'}>Start game</button>` : '<p class="note">Invite someone to your group first. Their name shows up here once they join.</p>'}</section>
    ${section('Finished', s.tiles.filter((g) => g.over))}
    <section class="card"><h2>Crosspatch players</h2>${s.players.filter((p) => p.tiles.stats.games || p.tiles.stats.best).map((p) => `<div class="player"><h3>${esc(p.name)}</h3><p>${plural(p.tiles.stats.games, 'game')}, ${plural(p.tiles.stats.wins, 'win')}, best turn ${p.tiles.stats.best}</p><div class="badges">${p.tiles.badges.map((id) => `<span>${esc(TILE_BADGES.find((b) => b.id === id).name)}</span>`).join('')}</div></div>`).join('') || '<p class="note">Stats start with your first word.</p>'}</section>`;
}

function board(app, g) {
  const { s, join } = ctx;
  const key = `${g.id}:${g.n}`;
  if (ui.key !== key) ui = { ...BLANK_UI(), key, order: ui.key.startsWith(g.id + ':') && g.turn !== s.you ? ui.order : null };
  const mine = !g.over && g.turn === s.you;
  const rack = [...(g.rack || '')];
  if (!ui.order || ui.order.length !== rack.length) ui.order = rack.map((_, i) => i);
  const placed = new Map(ui.placed.map((t) => [t.at, t]));
  const used = new Set(ui.placed.map((t) => t.i));
  const recent = new Set(g.log.at(-1)?.at || []);
  const tile = (l, blank) => `${l.toUpperCase()}<sub>${blank ? 0 : VALUES[l]}</sub>`;

  const cells = Array.from({ length: SIZE * SIZE }, (_, at) => {
    const here = g.board[at] === '.' ? null : g.board[at];
    const t = placed.get(at);
    const bonus = BONUS[at] || (at === CENTER ? 'star' : '');
    const where = `row ${Math.floor(at / SIZE) + 1}, column ${(at % SIZE) + 1}`;
    if (here) return `<span class="sq set${recent.has(at) ? ' recent' : ''}">${tile(here.toLowerCase(), here !== here.toLowerCase())}</span>`;
    if (t) return `<button class="sq set fresh" data-do="t-back" data-at="${at}" aria-label="${t.l}, ${where}. Take back">${tile(t.l, t.blank)}</button>`;
    return `<button class="sq b${bonus}" data-do="t-square" data-at="${at}" aria-label="${bonus || 'empty'}, ${where}">${bonus === 'star' ? '★' : bonus}</button>`;
  }).join('');

  const made = ui.placed.length ? evaluate(g.board, ui.placed) : null;
  const hint = made ? (made.error ? WHY[made.error] : `${made.words.map((w) => w.w.toUpperCase()).join(', ')}: ${plural(made.pts, 'point')}${made.sweep ? ` (includes ${SWEEP} for all seven)` : ''}`)
    : said || (ui.swapping ? 'Tap the tiles you want to get rid of.' : mine ? 'Tap a tile, then a square.' : '');
  const waiting = !g.over && !mine;

  app.innerHTML = `
    <div class="row between"><h1 class="turn">${esc(status(g))}</h1><button class="quiet" data-do="t-list">Your games</button></div>
    ${join}
    <div class="quilt-scores">${scoreLine(g)}</div>
    <p class="note">${esc(lastMove(g))} ${plural(g.bag, 'tile')} left in the bag.</p>
    <div class="quilt" role="group" aria-label="Crosspatch board">${cells}</div>
    <p class="said" role="status">${esc(hint)}</p>
    ${ui.blankAt !== null ? `<section class="card"><h3>Which letter is the blank?</h3><div class="chips">${[...'abcdefghijklmnopqrstuvwxyz'].map((l) => `<button data-do="t-blank" data-l="${l}">${l.toUpperCase()}</button>`).join('')}</div></section>` : ''}
    ${g.over || g.out.includes(s.you) ? '' : `<div class="rack">${ui.order.map((i) => (used.has(i) ? '<span></span>' : `<button class="${ui.picked === i || ui.swapping?.has(i) ? 'picked' : ''}" aria-pressed="${ui.picked === i || !!ui.swapping?.has(i)}" data-do="t-tile" data-i="${i}" aria-label="${rack[i] === '?' ? 'blank' : rack[i]}">${rack[i] === '?' ? '' : tile(rack[i])}</button>`)).join('')}</div>`}
    ${mine ? (ui.swapping ? `<div class="row keys"><button data-do="t-swap-off">Cancel</button><button class="go" data-do="t-swap" ${ui.swapping.size ? '' : 'disabled'}>Swap ${ui.swapping.size || ''}</button></div>`
      : `<button class="go" data-do="t-play" ${made && !made.error ? '' : 'disabled'}>Play</button>
        <div class="row keys"><button data-do="t-shuffle">Shuffle</button><button data-do="t-clear">Recall</button><button data-do="t-swap-on">Swap</button><button data-do="t-pass">Pass</button></div>`) : ''}
    ${waiting && ctx.code ? '<button class="go" data-do="t-nudge">Send a reminder</button>' : ''}
    ${g.over || g.out.includes(s.you) ? '' : `<button class="quiet" data-do="t-resign">Resign this game</button>`}
    ${g.log.length > 1 ? `<section class="card"><h3>Earlier turns</h3>${g.log.slice(0, -1).reverse().map((x) => `<p class="note">${esc(lastMove({ ...g, log: [x] }))}</p>`).join('')}</section>` : ''}`;
}

export function tileScreen(app, context) {
  ctx = context;
  const g = current(ctx.s);
  if (g) board(app, g);
  else list(app);
}

const confirmTap = (button, text) => {
  if (button.dataset.sure) return true;
  button.dataset.sure = 1;
  button.textContent = text;
  return false;
};
const move = (extra) => {
  const g = current(ctx.s);
  said = '';
  ctx.send({ t: 'tiles', game: g.id, n: g.n, ...extra });
};

// Each handler returns nothing; the app redraws afterwards.
const handlers = {
  't-open': (d) => { open = Number(d.id); said = ''; scrollTo(0, 0); },
  't-list': () => { open = null; said = ''; scrollTo(0, 0); },
  't-who': (d) => { if (!opponents.delete(d.id) && opponents.size < MAX_SEATS - 1) opponents.add(d.id); },
  't-new': () => { said = ''; ctx.send({ t: 'tiles', do: 'new', with: [...opponents] }); },
  't-tile': (d) => {
    const i = Number(d.i);
    if (ui.swapping) { if (!ui.swapping.delete(i)) ui.swapping.add(i); } else ui.picked = ui.picked === i ? null : i;
    ui.blankAt = null;
    said = '';
  },
  't-square': (d) => {
    const g = current(ctx.s);
    if (g.turn !== ctx.s.you || g.over || ui.swapping || ui.picked === null) return;
    const l = g.rack[ui.picked];
    if (l === '?') ui.blankAt = Number(d.at);
    else { ui.placed.push({ i: ui.picked, at: Number(d.at), l, blank: false }); ui.picked = null; }
    said = '';
  },
  't-blank': (d) => {
    ui.placed.push({ i: ui.picked, at: ui.blankAt, l: d.l, blank: true });
    ui.picked = ui.blankAt = null;
  },
  't-back': (d) => { ui.placed = ui.placed.filter((t) => t.at !== Number(d.at)); said = ''; },
  't-clear': () => { ui.placed = []; ui.picked = ui.blankAt = null; said = ''; },
  't-shuffle': () => { ui.order.sort(() => Math.random() - 0.5); },
  't-play': () => move({ do: 'play', tiles: ui.placed.map(({ at, l, blank }) => ({ at, l, blank })) }),
  't-swap-on': () => { ui.swapping = new Set(); ui.placed = []; ui.picked = ui.blankAt = null; said = ''; },
  't-swap-off': () => { ui.swapping = null; },
  't-swap': () => { const g = current(ctx.s); move({ do: 'swap', letters: [...ui.swapping].map((i) => g.rack[i]).join('') }); },
};

export const TILE_DO = {
  ...Object.fromEntries(Object.entries(handlers).map(([k, f]) => [k, (d, b, context) => { ctx = context; f(d, b); }])),
};
// These two need a second tap, or talk to the phone, so they must not redraw over the button.
export const TILE_TAPS = {
  't-pass': (d, b, context) => { ctx = context; if (confirmTap(b, 'Tap again to pass')) move({ do: 'swap', letters: '' }); },
  't-resign': (d, b, context) => { ctx = context; if (confirmTap(b, 'Tap again to resign')) move({ do: 'resign' }); },
  't-nudge': async (d, b, context) => {
    const url = location.origin + location.pathname + '?room=' + context.code;
    try {
      if (navigator.share) return await navigator.share({ title: 'Crosspatch', text: 'Your turn in Crosspatch', url });
      await navigator.clipboard.writeText(`Your turn in Crosspatch: ${url}`);
      b.textContent = 'Copied. Paste it in a message.';
    } catch (e) { if (e?.name !== 'AbortError') b.textContent = 'Could not share'; }
  },
};
