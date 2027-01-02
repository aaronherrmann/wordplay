import { live, practice, store, groupDictionary, localDictionary } from './net.js';
import { mountBoard } from './play.js';
import { defines } from './core/words.js';
import { ACHIEVEMENTS, BIG } from './core/stats.js';
import { GAMES, standings } from './core/games.js';
import { rankOf, HONEY_BADGES } from './core/honeycomb.js';
import { LENGTH, TRIES, FIVE_BADGES } from './core/five.js';
import { tileScreen, tileReceive, tileReset, tileWaiting, TILE_DO, TILE_TAPS } from './quilt.js';

const PREVIEW = document.documentElement.hasAttribute('data-preview'); // no server behind this copy
const $ = (id) => document.getElementById(id);
const app = $('app');
const define = $('define');
const drafts = {}; // definitions typed but not added yet, by word
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

let me = store.get('me');
if (!me?.token) {
  me = { name: '', token: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('') };
  store.set('me', me);
}
let code = null; // room code, or null in practice
let conn = null;
let s = null; // latest view of the room
let skew = -Infinity; // server clock minus ours
let error = '';
let asked = null; // the word tapped in the results
let game = null; // the mounted board
let shown = '';
let at = 'games'; // the game this phone is looking at, or 'games' for the picker
let typed = ''; // the Honeycomb word being spelled
let note = null; // the answer to the last Honeycomb word
let shuffled = null; // {day, outer}: the order of the six outer letters on this phone
let five = { key: '', typed: '', note: null }; // the guess being typed
let tab = 'daily'; // 'daily' or 'timed', on the Honeycomb and Five Letters screens
let book = null; // dictionary changes while the dictionary screen is open, else null
let bookCode = null; // whose dictionary that is: a group code, or null for practice
let pending = new Map(); // words sent but not answered yet
let sent = 0;
const serverNow = () => Date.now() + (Number.isFinite(skew) ? skew : 0);

/* ---- the groups this phone belongs to ---- */
const isCode = (c) => /^(?:[A-Z]{8}|[A-Z]{6})$/.test(c);
const groups = () => {
  const list = store.get('groups') || (store.get('room') ? [{ code: store.get('room'), names: [] }] : []);
  return list.filter((g) => isCode(g?.code));
};
const forgetGroup = (c) => store.set('groups', groups().filter((g) => g.code !== c));
function rememberGroup(c, names) {
  store.set('groups', [{ code: c, names }, ...groups().filter((g) => g.code !== c)].slice(0, 8));
}

/* ---- joining and leaving ---- */
const hello = () => ({ token: me.token, name: me.name });

function enter(roomCode) {
  leave();
  at = 'games';
  code = roomCode;
  store.set('room', code);
  history.replaceState(null, '', '?room=' + code);
  conn = live(code, hello, { onMessage: receive, onStatus: (up, why) => { $('net').hidden = up; $('net').textContent = why || 'Reconnecting…'; } });
}
async function enterPractice() {
  leave();
  at = 'games';
  app.innerHTML = '<p class="count">Setting up…</p>';
  try { conn = await practice(hello, { onMessage: receive }); } catch { error = 'The word list did not load. Check your connection and try again.'; home(); }
}
function leave() {
  conn?.close();
  game?.stop();
  conn = s = game = asked = book = null;
  code = null;
  shown = '';
  skew = -Infinity;
  pending.clear();
  typed = '';
  note = shuffled = null;
  five = { key: '', typed: '', note: null };
  tab = 'daily';
  tileReset();
  $('net').hidden = true;
}

const REFUSED = {
  'no-room': 'No group has that code. Check the letters.',
  'slow-down': 'Too many wrong codes. Wait ten minutes, then try again.',
  'name-taken': 'Someone in this group is already playing with that name. Add an initial.',
  'need-name': 'Type your name to join.',
  full: 'This group already has 12 players. Remove someone who has left first.',
};
function receive(m) {
  if (m.now) skew = Math.max(skew, m.now - Date.now());
  if (m.t === 'refused') {
    const wanted = m.why === 'no-room' ? '' : code;
    if (m.why === 'no-room') { store.set('room', null); forgetGroup(code); }
    leave();
    error = REFUSED[m.why] || 'Could not join.';
    return home(wanted);
  }
  if (m.t === 'state') {
    const first = !s;
    s = m;
    if (code) rememberGroup(code, s.players.map((p) => p.name));
    if (s.phase !== 'playing') pending.clear();
    else if (first || pending.size) for (const [n, p] of pending) if (Date.now() - p.at > 1500) { p.at = Date.now(); send({ t: 'word', n, ...p.word }); }
    render();
  }
  if (m.t === 'word') {
    if (!pending.delete(m.n)) return;
    flash(m);
  }
  if (m.t === 'dict-ok') {
    delete drafts[m.word];
    if (define.open && define.dataset.word === m.word) define.close();
    if (at === 'honeycomb') send({ t: 'honey', day: s.honey.day, word: m.word });
    if (at === 'five') send({ t: 'five', day: s.five.day, word: m.word });
  }
  if (m.t === 'tiles') {
    tileReceive(m);
    if (at === 'tiles' && !book) tiles();
  }
  if (m.t === 'honey') {
    note = m;
    if (at === 'honeycomb' && !book) honeycomb();
  }
  if (m.t === 'rword') {
    if (at !== 'round' || s.phase !== 'playing') return;
    if (s.round.game === 'five') { five.note = m; if (m.why === 'ok') five.typed = ''; } else note = m;
    roundPlay();
  }
  if (m.t === 'five') {
    five.note = m;
    if (m.why === 'ok') five.typed = '';
    if (at === 'five' && !book) fiveLetters();
  }
  if (m.t === 'undefined-word') defineError();
}
const send = (m) => conn?.send(m);

/* ---- screens ---- */
function home(wanted = '') {
  book = null;
  shown = 'home';
  app.className = '';
  const mine = PREVIEW || wanted ? [] : groups();
  const join = `<div><label for="code">${mine.length ? 'Join another group' : 'Join a group with its code'}</label><div class="row"><input id="code" maxlength="8" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"><button value="join">Join</button></div></div>`;
  app.innerHTML = `
    <div class="cubes" aria-hidden="true">${[...'WORDPLAY'].map((c) => `<span>${c}</span>`).join('')}</div>
    <h1>${wanted ? 'Join the family games' : 'Word games for the family'}</h1>
    ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
    <form id="home" class="card">
      <div><label for="name">Your name</label><input id="name" maxlength="14" autocomplete="given-name" autocorrect="off" value="${esc(me.name)}"></div>
      ${PREVIEW ? `<button class="go" value="practice">Play a round</button><p class="note">This preview plays against two computer players, Pip and Dot. The version your family joins from their own phones uses the same game.</p>
      <button type="button" class="quiet" data-do="dict-open">Practice dictionary</button>` : `
      ${wanted ? `<button class="go" value="join">Join</button><input id="code" type="hidden" value="${esc(wanted)}">` : `
      ${mine.length ? `<div><h3>Your groups</h3><ul class="groups">${mine.map((g) => `<li><button type="button" data-do="open" data-code="${g.code}"><b>${g.code}</b><small>${esc(g.names.join(', '))}</small></button><div class="row between"><button type="button" class="quiet" data-do="dict-open" data-code="${g.code}">Dictionary</button><button type="button" class="quiet" data-do="forget" data-code="${g.code}">Forget on this phone</button></div></li>`).join('')}</ul></div>` : ''}
      ${join}
      <div><button ${mine.length ? '' : 'class="go" '}value="new">Start a new group</button><p class="note">Only if nobody has given you a code. A new group has its own players and dictionary.</p></div>`}
      <button class="quiet" value="practice">Practice against the computer</button>`}
    </form>
    <p class="fine">A homemade, non-commercial project for friends and family. Not affiliated with or endorsed by any game company or publisher.</p>`;
  error = '';
  $('home').onsubmit = async (e) => {
    e.preventDefault();
    let action = e.submitter?.value;
    const typed = ($('code')?.value || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (action === 'new' && typed) action = 'join';
    if (!action) action = typed ? 'join' : null;
    me.name = $('name').value.trim();
    store.set('me', me);
    if (!me.name) { error = REFUSED['need-name']; home(wanted); return $('name').focus(); }
    if (!action) return;
    if (action === 'practice') return enterPractice();
    if (action === 'join') {
      if (!isCode(typed)) { error = 'A group code has 8 letters.'; home(wanted); return $('code').focus(); }
      return enter(typed);
    }
    try {
      const r = await fetch('api/rooms', { method: 'POST' });
      if (!r.ok) throw 0;
      enter((await r.json()).code);
    } catch { error = 'Could not reach the game server. Try again in a moment.'; home(); }
  };
}

function render() {
  if (book && (s.phase === 'lobby' || s.phase === 'results')) {
    book = s.changes;
    closeStale();
    return dictLists();
  }
  book = null;
  // A round starting pulls everyone in, except someone in the middle of a daily puzzle.
  const game = s.round?.game || 'cubes';
  const live = s.phase === 'playing' || s.phase === 'countdown';
  const solo = at === 'tiles' || ((at === 'honeycomb' || at === 'five') && tab === 'daily');
  if (live && !solo) at = game === 'cubes' ? 'cubes' : 'round';
  if (at === 'round' && (s.phase === 'lobby' || game === 'cubes')) at = game === 'cubes' ? 'cubes' : 'games';
  if (s.phase === 'playing' && at === 'cubes') return play();
  if (s.phase === 'playing' && at === 'round') return roundPlay();
  game_stop();
  shown = at === 'cubes' || at === 'round' ? s.phase : at;
  app.className = '';
  const focus = document.activeElement?.id;
  if (at === 'honeycomb') honeycomb();
  else if (at === 'five') fiveLetters();
  else if (at === 'tiles') tiles();
  else if (at === 'games') picker();
  else if (s.phase === 'countdown') { app.innerHTML = '<div class="count" role="status">Get ready<b id="n"></b></div>'; tick(); }
  else if (at === 'round') roundResults();
  else if (s.phase === 'results' && game === 'cubes') results();
  else lobby();
  if (focus) $(focus)?.focus();
  if (s.phase === 'countdown' && (at === 'cubes' || at === 'round')) closeDialogs();
  closeStale();
}

const seg = (key, options) => `<div class="seg" role="group">${options.map(([v, label]) => `<button id="set-${key}-${v}" data-do="set" data-k="${key}" data-v="${esc(JSON.stringify(v))}" aria-pressed="${s.settings[key] === v}" ${s.you === s.host ? '' : 'disabled'}>${label}</button>`).join('')}</div>`;

// How strong the computer players are. Practice only.
const levelCard = () => (code ? '' : `<section class="card"><h3>Computer players</h3>${seg('level', [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard']])}</section>`);

function picker() {
  const link = location.origin + location.pathname + '?room=' + code;
  const online = s.players.filter((p) => p.online).map((p) => (p.id === s.you ? 'you' : p.name));
  app.innerHTML = `
    <div class="row between"><h1>${code ? 'Pick a game' : 'Practice'}</h1><button class="quiet" data-do="leave">${code ? 'Switch group' : 'Leave'}</button></div>
    ${code ? '' : '<p class="note">You against two computer players, Pip and Dot. Nothing here counts for a group.</p>'}
    ${levelCard()}
    <div class="games">${GAMES.map((g) => `<button id="game-${g.id}" data-do="pick" data-game="${g.id}"><b>${g.name}</b><small>${g.id === 'tiles' && tileWaiting(s) ? `<b class="due">Your turn in ${plural(tileWaiting(s), 'game')}</b>` : g.id === 'cubes' && s.phase === 'results' && (s.round.game || 'cubes') === 'cubes' ? 'Last round’s results are up.' : g.blurb}</small></button>`).join('')}</div>
    <section class="card"><h2>Leaderboard</h2><p class="note">All games, ${code ? 'for this group' : 'in practice on this phone'}. Ranked by wins, then badges.</p>
      <table class="board-table"><thead><tr><th>Player</th><th>Wins</th><th>Badges</th><th>Played</th></tr></thead><tbody>${standings(s.players).map((p) => `<tr class="${p.id === s.you ? 'you' : ''}"><td>${esc(p.name)}</td><td>${p.wins}</td><td>${p.badges}</td><td>${p.rounds}</td></tr>`).join('')}</tbody></table></section>
    ${code ? `<section class="card"><div class="row between"><div><h3>Group code</h3><div class="code">${esc(code)}</div></div><button id="share" data-do="share">Send link</button></div><div class="link">${esc(link)}</div>
      <p class="note">Here now: ${esc(online.join(', '))}</p>
      <button class="quiet" data-do="dict-open">Group dictionary</button></section>` : '<section class="card"><button class="quiet" data-do="dict-open">Practice dictionary</button></section>'}`;
}

function lobby() {
  app.innerHTML = `
    <div class="row between"><h1>Word Cubes</h1><button class="quiet" data-do="games">All games</button></div>
    ${levelCard()}
    <section class="card"><ul class="people">${s.players.map((p) => `<li class="${p.online ? '' : 'off'}"><i></i><b>${esc(p.name)}${p.id === s.you ? ' (you)' : ''}</b>${p.online ? `<span>${p.wins ? plural(p.wins, 'win') : ''}</span>` : ''}${p.id === s.host ? '<em>Host</em>' : ''}${s.you === s.host && p.id !== s.you && code && !p.online ? `<button class="quiet" data-do="remove" data-id="${esc(p.id)}">Remove</button>` : ''}${s.you === s.host && p.id !== s.you && code ? `<button class="quiet" data-do="host" data-id="${esc(p.id)}">Make host</button>` : ''}</li>`).join('')}</ul></section>
    <section class="card">${s.you === s.host ? '' : `<p class="note">Only ${esc(s.players.find((p) => p.id === s.host)?.name)}, the host, can change these.</p>`}<h3>Round length</h3>${seg('seconds', [[60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min']])}
      <h3>Board</h3>${seg('size', [[4, '4 × 4'], [5, '5 × 5']])}
      <h3>Shortest word</h3>${seg('minLength', [[3, '3 letters'], [4, '4 letters']])}
      <h3>If two people find the same word</h3>${seg('cancelShared', [[true, 'Nobody scores'], [false, 'Both score']])}
      <button class="quiet" data-do="dict-open">${code ? 'Group dictionary' : 'Practice dictionary'}</button></section>
    ${statsCards()}
    <div class="stay" style="grid-template-columns:1fr"><button class="go" id="start" data-do="start">Start round</button></div>`;
}

function game_stop() {
  game?.stop();
  game = null;
}

function play() {
  const r = s.round;
  const key = 'play' + s.rounds;
  if (shown !== key) {
    game?.stop();
    shown = key;
    closeDialogs();
    app.className = 'play';
    app.innerHTML = `<div class="bar"><div id="clock" role="timer"></div><div class="rivals" id="rivals"></div></div><div class="time"><i id="left"></i></div>
      <div id="word" aria-live="polite"></div><div id="board" aria-label="Letter board. Swipe, tap or type words."></div>
      <div class="bar"><b id="tally"></b><button class="quiet" id="done" data-do="done"></button></div><div class="mine" id="mine"></div>`;
    game = mountBoard($('board'), r.board, submit, (w) => {
      if (w) { clearTimeout(flash.timer); $('word').className = ''; $('word').textContent = w; } else if (!$('word').className) $('word').textContent = '';
    });
    keepAwake();
  }
  $('rivals').innerHTML = s.players.filter((p) => p.id !== s.you && p.online).map((p) => `<span>${esc(p.name)} <b>${r.done[p.id] ? 'done' : r.counts[p.id]}</b></span>`).join('');
  const mine = [...r.mine].reverse();
  $('mine').innerHTML = mine.map((x) => `<span>${esc(x.w)}</span>`).join('');
  $('tally').textContent = `${plural(mine.length, 'word')}, ${plural(mine.reduce((n, x) => n + x.pts, 0), 'point')}`;
  $('done').textContent = r.done[s.you] ? 'Keep looking' : 'I’m done';
  tick();
}
function submit(path) {
  const word = { round: s.rounds, path };
  const n = ++sent;
  pending.set(n, { word, at: Date.now() });
  send({ t: 'word', n, ...word });
}
const WHY = { no: 'not in the dictionary', again: 'already found', short: 'too short', closed: 'too late', bad: '' };
const CHEERS = ['Nice one!', 'Brilliant!', 'Unbelievable!'];
function celebrate(word, pts) {
  $('cheer')?.remove();
  const tier = Math.min(word.length - BIG, CHEERS.length - 1);
  const box = document.createElement('div');
  box.id = 'cheer';
  box.setAttribute('role', 'status');
  const bits = Array.from({ length: 28 + tier * 14 }, (_, i) => {
    const angle = Math.random() * Math.PI * 2;
    const far = 60 + Math.random() * 140;
    return `<i style="--x:${Math.cos(angle) * far}px;--y:${Math.sin(angle) * far}px;--r:${Math.random() * 720 - 360}deg;--c:${['#ffcb2e', '#ff6b6b', '#4ade80', '#fff9ea', '#7dd3fc'][i % 5]}"></i>`;
  }).join('');
  // Only below the board, so nothing ever hides a letter you are about to use.
  box.style.top = `${Math.min($('board').getBoundingClientRect().bottom + 4, innerHeight - 90)}px`;
  box.innerHTML = `${bits}<div><strong>${CHEERS[tier]}</strong><b>${esc(word)}</b><span>+${pts}</span></div>`;
  document.body.append(box);
  setTimeout(() => box.remove(), 1700);
}
function flash(m) {
  if (m.why === 'ok' && m.w.length >= BIG && $('board')) celebrate(m.w, m.pts);
  const el = $('word');
  if (!el || document.querySelector('#board .on')) return;
  el.className = m.why === 'ok' ? 'ok' : m.why === 'no' ? 'no' : 'again';
  el.textContent = m.w || '';
  const note = document.createElement('small');
  note.textContent = m.why === 'ok' ? '+' + m.pts : WHY[m.why];
  el.append(note);
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => { el.className = ''; el.textContent = ''; }, 1100);
}

function results() {
  const r = s.round;
  const ranked = s.players.filter((p) => r.scores[p.id] || p.online).map((p) => ({ ...p, ...(r.scores[p.id] || { total: 0, words: [] }) })).sort((a, b) => b.total - a.total);
  const top = ranked[0]?.total || 0;
  const best = ranked.filter((p) => p.total === top);
  const title = !top ? 'Nobody scored' : best.length > 1 ? `${best.map((p) => p.name).join(' and ')} tie` : best[0].id === s.you ? 'You win!' : `${best[0].name} wins`;
  const chip = (x, where) => `<button class="${x.status || ''}" data-do="ask" data-w="${esc(x.w)}" data-at="${esc(where)}"><span>${esc(x.w)}</span>${x.status === 'no' ? '<b>Add</b>' : x.pts ? `<b>${x.pts}</b>` : ''}</button>`;
  const ask = (where) => {
    if (asked?.at !== where) return '';
    const known = !s.changes.removed.includes(asked.w);
    const d = own(s.changes.definitions, asked.w);
    return `<div class="ask" role="status"><span><b>${esc(asked.w)}</b>${d ? `: ${esc(d.text)} <small>(${esc(d.by)})</small>` : known ? ' is in your group’s dictionary.' : ' was removed from your group’s dictionary.'}</span><button id="fix" data-do="fix" data-w="${esc(asked.w)}" data-on="${known ? '' : 1}">${known ? 'Remove it for everyone' : 'Put it back'}</button></div>`;
  };
  const unknown = (p) => {
    const list = p.words.filter((x) => x.status === 'no');
    return list.length ? `<div class="unknown"><p><b>Not in the dictionary.</b> Know what it means? Define it to add it and score it.</p><div class="chips">${list.map((x) => chip(x, p.id)).join('')}</div></div>` : '';
  };
  app.innerHTML = `
    <div class="row between"><h1>${esc(title)}</h1><button class="quiet" data-do="games">All games</button></div>
    <div class="rank">${ranked.map((p) => `<div class="${top && p.total === top ? 'top' : ''}"><span>${esc(p.name)}</span><i style="width:${top ? (p.total / top) * 100 : 0}%">${p.total}</i></div>`).join('')}</div>
    <p class="note">Tap a word to remove it, or to read a definition someone wrote. Scores update for everyone.</p>
    ${finalBoard(r.board)}
    ${newBadges()}
    ${longestCard(r)}
    ${ranked.map((p) => `<section class="card"><div class="row between"><h2>${p.id === s.you ? 'Your words' : esc(p.name)}</h2><span class="note">${plural(p.wins, 'win')}, ${p.points} points in all</span></div>
      ${ask(p.id)}<div class="chips">${p.words.filter((x) => x.status !== 'no').map((x) => chip(x, p.id)).join('') || 'No words scored this round'}</div>${unknown(p)}</section>`).join('')}
    ${r.missed.length ? `<section class="card"><h2>${r.missedCount} everyday words nobody found</h2>${ask('missed')}<div class="chips">${r.missed.map((w) => chip({ w }, 'missed')).join('')}</div></section>` : ''}
    ${statsCards()}
    <div class="stay"><button class="go" id="start" data-do="start">Next round</button><button data-do="lobby" class="go" style="background:var(--ivory)">Setup</button></div>`;
}

/* ---- Honeycomb ---- */
const SAID = { again: 'Already found', short: 'Words need 4 letters', center: 'Use the middle letter', letters: 'Only these seven letters', no: 'Not in the dictionary', 'new-day': 'There’s a new puzzle today', full: 'That’s enough for one day' };
// The hexagons and buttons, shared by the daily puzzle and timed rounds.
function comb(p) {
  if (shuffled?.key !== p.letters) { shuffled = { key: p.letters, outer: [...p.letters.slice(1)] }; typed = ''; note = null; }
  const cell = (c, mid) => `<button type="button" class="cell${mid ? ' mid' : ''}" data-do="letter" data-c="${c}">${c.toUpperCase()}</button>`;
  const o = shuffled.outer;
  return `<div id="spelling" aria-live="polite">${esc(typed.toUpperCase())}</div>
    <p class="said" role="status">${note && !typed ? `<b>${esc(note.word)}</b> ${note.why === 'ok' ? `${note.pangram ? 'uses all seven! ' : ''}+${note.pts}` : SAID[note.why] || ''}` : ''}</p>
    <div class="comb"><div>${cell(o[0])}${cell(o[1])}</div><div>${cell(o[2])}${cell(p.center, true)}${cell(o[3])}</div><div>${cell(o[4])}${cell(o[5])}</div></div>
    <div class="row keys"><button data-do="rub">Delete</button><button data-do="shuffle">Shuffle</button><button data-do="enter">Enter</button></div>`;
}
const wordChips = (words, none) => `<div class="chips">${[...words].sort((a, b) => (a.w < b.w ? -1 : 1)).map((x) => `<span class="word${x.pangram ? ' all' : ''}">${esc(x.w)}</span>`).join('') || none}</div>`;
const playerName = (id) => esc(s.players.find((p) => p.id === id)?.name || '');
const table = (rows) => `<table class="board-table"><tbody>${rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</tbody></table>`;
const starting = () => s.phase === 'playing' || s.phase === 'countdown';
// Title, the daily/timed switch, and a way into a round that is already going.
function soloHead(title) {
  const on = starting() ? GAMES.find((g) => g.id === (s.round.game || 'cubes')) : null;
  return `<div class="row between"><h1>${title}</h1><button class="quiet" data-do="games">All games</button></div>
    ${on ? `<button class="go" data-do="pick" data-game="${on.id}">A ${on.name} round is on. Join</button>` : ''}
    <div class="seg tabs" role="group">${[['daily', 'Daily puzzle'], ['timed', 'Timed round']].map(([v, label]) => `<button id="tab-${v}" data-do="tab" data-v="${v}" aria-pressed="${tab === v}">${label}</button>`).join('')}</div>`;
}
const timedCard = (game, how) => `${levelCard()}<section class="card"><h2>Race each other now</h2><p class="note">${how}</p>
    <h3>Round length</h3>${seg('seconds', [[60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min']])}
    ${s.you === s.host ? '' : '<p class="note">Only the host can change the length.</p>'}
    <button class="go" id="start" data-do="start" data-game="${game}" ${starting() ? 'disabled' : ''}>Start a timed round</button></section>`;
const honeyPlayers = () => `<section class="card"><h2>Honeycomb players</h2>${s.players.filter((p) => p.honey.stats.days || p.honey.stats.rounds).map((p) => `<div class="player"><h3>${esc(p.name)}</h3><p>${plural(p.honey.stats.days, 'day')}, ${plural(p.honey.stats.rounds || 0, 'timed round')}, ${plural(p.honey.stats.wins, 'win')}, ${p.honey.stats.points} points</p><div class="badges">${p.honey.badges.map((id) => `<span>${esc(HONEY_BADGES.find((b) => b.id === id).name)}</span>`).join('')}</div></div>`).join('') || '<p class="note">Stats start with your first word.</p>'}</section>`;

function honeycomb() {
  app.className = '';
  if (tab === 'timed') {
    app.innerHTML = `${soloHead('Honeycomb')}${timedCard('honeycomb', 'Fresh letters for everyone. Most points when the clock stops wins.')}${honeyPlayers()}`;
    return;
  }
  const h = s.honey;
  const board = comb(h);
  const score = h.words.reduce((n, x) => n + x.pts, 0);
  const last = h.last;
  app.innerHTML = `
    ${soloHead('Honeycomb')}
    <div><div class="row between"><b>${rankOf(score, h.goal)}</b><span>${plural(score, 'point')}</span></div><div class="time"><i style="transform:scaleX(${Math.min(1, score / h.goal)})"></i></div></div>
    ${board}
    ${note?.why === 'no' && !typed ? `<button class="quiet" data-do="define" data-w="${esc(note.word)}" ${starting() ? 'disabled' : ''}>Know what it means? Define it to add it</button>` : ''}
    <section class="card"><h2>Your words (${h.words.length})</h2>${wordChips(h.words, 'None yet today. Every word uses the middle letter.')}</section>
    <section class="card"><h2>Today</h2>${h.table.length ? table(h.table.map((r) => [playerName(r.id), `${r.score} <small>(${plural(r.words, 'word')})</small>`])) : '<p class="note">Nobody has scored yet.</p>'}</section>
    ${last ? `<section class="card"><h2>Last puzzle</h2>${table(last.table.map((r) => [esc(r.name), r.score]))}${last.missed.length ? `<p class="note">Everyday words nobody found: ${esc(last.missed.join(', '))}</p>` : ''}</section>` : ''}
    ${honeyPlayers()}`;
}
// Which letter game is on screen and accepting input.
const typing = () => (at === 'round' ? (s.phase === 'playing' ? s.round.game : null) : (at === 'honeycomb' || at === 'five') && tab === 'daily' ? at : null);
const redraw = () => (at === 'round' ? roundPlay() : at === 'five' ? fiveLetters() : honeycomb());
function spell(next) {
  typed = next.slice(0, 19);
  note = null;
  redraw();
}
function enterWord() {
  if (!typed) return;
  send(at === 'round' ? { t: 'rword', round: s.rounds, word: typed } : { t: 'honey', day: s.honey.day, word: typed });
  typed = '';
  redraw();
}
addEventListener('keydown', (e) => {
  if (!s || typing() !== 'honeycomb' || book || define.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^[a-z]$/i.test(e.key)) spell(typed + e.key.toLowerCase());
  else if (e.key === 'Backspace') spell(typed.slice(0, -1));
  else if (e.key === 'Enter' && !e.target.closest?.('button')) enterWord();
  else return;
  e.preventDefault();
});

/* ---- Five Letters ---- */
const GUESSED = { short: 'Type five letters', no: 'Not in the dictionary', again: 'You already tried that', over: 'You’re done for today', 'new-day': 'There’s a new word today' };
const KEYS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
// The grid of guesses and the keyboard, shared by the daily word and timed rounds.
const markName = { hit: 'right place', near: 'wrong place', miss: 'not in the word' };
const guessRow = (letters, marks = []) => `<div class="guess">${Array.from({ length: LENGTH }, (_, i) => `<span class="${marks[i] || ''}"${marks[i] ? ` aria-label="${letters[i]}, ${markName[marks[i]]}"` : ''}>${(letters[i] || '').toUpperCase()}</span>`).join('')}</div>`;
function fiveBoard(key, past, over, status) {
  if (five.key !== key) five = { key, typed: '', note: null };
  const { typed: now, note: said } = five;
  const rank = { miss: 1, near: 2, hit: 3 };
  const best = {};
  for (const r of past) [...r.w].forEach((c, i) => { if (!best[c] || rank[r.marks[i]] > rank[best[c]]) best[c] = r.marks[i]; });
  const rows = past.map((r) => guessRow(r.w, r.marks));
  if (!over) rows.push(guessRow(now));
  while (rows.length < TRIES) rows.push(guessRow(''));
  const button = (c) => `<button type="button" class="${best[c] || ''}" data-do="key" data-c="${c}">${c.toUpperCase()}</button>`;
  return `<div class="guesses">${rows.join('')}</div>
    <p class="said" role="status">${over ? status : said && said.why !== 'ok' ? `<b>${esc(said.word)}</b> ${GUESSED[said.why] || ''}` : ''}</p>
    ${over ? '' : `<div class="keyboard">${KEYS.map((line, i) => `<div>${i === 2 ? '<button type="button" class="wide" data-do="guess">Enter</button>' : ''}${[...line].map(button).join('')}${i === 2 ? '<button type="button" class="wide" data-do="unkey" aria-label="Delete">⌫</button>' : ''}</div>`).join('')}</div>`}`;
}
const fivePlayers = () => `<section class="card"><h2>Five Letters players</h2>${s.players.filter((p) => p.five.stats.days || p.five.stats.rounds).map((p) => `<div class="player"><h3>${esc(p.name)}</h3><p>${p.five.stats.solved} of ${p.five.stats.days + (p.five.stats.rounds || 0)} solved, ${plural(p.five.stats.wins, 'win')}, daily streak ${p.five.stats.streak} (best ${p.five.stats.bestStreak})</p><div class="badges">${p.five.badges.map((id) => `<span>${esc(FIVE_BADGES.find((b) => b.id === id).name)}</span>`).join('')}</div></div>`).join('') || '<p class="note">Stats start with your first finished word.</p>'}</section>`;

function fiveLetters() {
  app.className = '';
  if (tab === 'timed') {
    app.innerHTML = `${soloHead('Five Letters')}${timedCard('five', 'A fresh word for everyone. Fewest guesses wins, and a tie goes to whoever solved it first.')}${fivePlayers()}`;
    return;
  }
  const f = s.five;
  const over = !!f.answer;
  const board = fiveBoard(f.day, f.rows, over, f.solved ? `Solved in ${f.solved}!` : `The word was <b>${esc(f.answer)}</b>`);
  const said = five.note;
  app.innerHTML = `
    ${soloHead('Five Letters')}
    ${board}
    ${said?.why === 'no' && !over ? `<button class="quiet" data-do="define" data-w="${esc(said.word)}" ${starting() ? 'disabled' : ''}>Know what it means? Define it to add it</button>` : ''}
    ${over ? '<p class="note" style="text-align:center">A new daily word arrives at midnight Eastern. Play a timed round any time.</p>' : ''}
    <section class="card"><h2>Today</h2>${f.table.length ? table(f.table.map((r) => [playerName(r.id), r.solved ? `Solved in ${r.tries}` : r.done ? 'Missed it' : `${r.tries} ${r.tries === 1 ? 'guess' : 'guesses'}`])) : '<p class="note">Nobody has guessed yet.</p>'}</section>
    ${f.last ? `<section class="card"><h2>Last word: ${esc(f.last.answer.toUpperCase())}</h2>${table(f.last.table.map((r) => [esc(r.name), r.tries ? `Solved in ${r.tries}` : 'Missed it']))}</section>` : ''}
    ${fivePlayers()}`;
}
function typeGuess(next) {
  const r = at === 'round' ? s.round : null;
  if (r ? r.done[s.you] && (r.solved || r.rows.length >= TRIES) : s.five.answer) return;
  five.typed = next.slice(0, LENGTH);
  five.note = null;
  redraw();
}
function sendGuess() {
  if (!five.typed) return;
  if (five.typed.length < LENGTH) five.note = { word: five.typed, why: 'short' };
  else send(at === 'round' ? { t: 'rword', round: s.rounds, word: five.typed } : { t: 'five', day: s.five.day, word: five.typed });
  redraw();
}

/* ---- timed rounds of Honeycomb and Five Letters ---- */
function roundPlay() {
  const r = s.round;
  const honey = r.game === 'honeycomb';
  if (shown !== 'round' + s.rounds) {
    game_stop();
    shown = 'round' + s.rounds;
    typed = '';
    note = shuffled = null;
    five = { key: 'r' + s.rounds, typed: '', note: null };
    closeDialogs();
    keepAwake();
    scrollTo(0, 0);
  }
  app.className = '';
  const over = !honey && (r.solved || r.rows.length >= TRIES);
  const rivals = s.players.filter((p) => p.id !== s.you && p.online).map((p) => `<span>${esc(p.name)} <b>${r.done[p.id] ? 'done' : r.counts[p.id]}</b></span>`).join('');
  const body = honey ? comb(r) : fiveBoard('r' + s.rounds, r.rows, over, r.solved ? `Solved in ${r.solved}! Waiting for the others.` : 'Out of guesses. Waiting for the others.');
  app.innerHTML = `<div class="bar"><div id="clock" role="timer"></div><div class="rivals">${rivals}</div></div><div class="time"><i id="left"></i></div>
    ${body}
    ${honey ? `<div class="bar"><b>${plural(r.mine.length, 'word')}, ${plural(r.mine.reduce((n, x) => n + x.pts, 0), 'point')}</b><button class="quiet" data-do="done">${r.done[s.you] ? 'Keep looking' : 'I’m done'}</button></div>${wordChips(r.mine, '')}`
      : over ? '' : `<button class="quiet" data-do="done">${r.done[s.you] ? 'Keep guessing' : 'Give up'}</button>`}`;
  tick();
}
function roundResults() {
  const r = s.round;
  const honey = r.game === 'honeycomb';
  const ranked = Object.entries(r.scores).map(([id, x]) => ({ id, ...x })).sort((a, b) => b.total - a.total || (a.at || 0) - (b.at || 0));
  const top = ranked[0];
  const tied = top?.total ? ranked.filter((x) => x.total === top.total && (x.at || 0) === (top.at || 0)) : [];
  const title = !tied.length ? 'Nobody scored' : tied.length > 1 ? `${tied.map((x) => playerName(x.id)).join(' and ')} tie` : top.id === s.you ? 'You win!' : `${playerName(top.id)} wins`;
  const add = (list) => (list.length ? `<div class="unknown"><p><b>Not in the dictionary.</b> Know what it means? Define it to add it.</p><div class="chips">${list.map((w) => `<button class="no" data-do="define" data-w="${esc(w)}"><span>${esc(w)}</span><b>Add</b></button>`).join('')}</div></div>` : '');
  const card = (x) => {
    const head = `<div class="row between"><h2>${x.id === s.you ? 'You' : playerName(x.id)}</h2><span class="note">${honey ? plural(x.total, 'point') : x.tries ? `Solved in ${x.tries}, ${Math.round((x.at - r.startsAt) / 1000)}s` : 'Missed it'}</span></div>`;
    if (!honey) return `<section class="card">${head}<div class="guesses small">${x.rows.map((g) => guessRow(g.w, g.marks)).join('')}</div>${add((r.unknown[x.id] || []).filter((w) => s.changes.added.indexOf(w) < 0))}</section>`;
    return `<section class="card">${head}<div class="chips">${x.words.filter((w) => w.status === 'ok').map((w) => `<span class="word">${esc(w.w)} <b>${w.pts}</b></span>`).join('') || 'No words scored'}</div>${add(x.words.filter((w) => w.status === 'no').map((w) => w.w))}</section>`;
  };
  app.innerHTML = `
    <div class="row between"><h1>${title}</h1><button class="quiet" data-do="games">All games</button></div>
    ${honey ? '' : `<p>The word was <b>${esc(r.answer.toUpperCase())}</b></p>`}
    ${ranked.map(card).join('')}
    ${honey && r.missed.length ? `<section class="card"><h2>Everyday words nobody found</h2><p>${esc(r.missed.join(', '))}</p></section>` : ''}
    ${honey ? honeyPlayers() : fivePlayers()}
    <div class="stay"><button class="go" id="start" data-do="start" data-game="${r.game}">Next round</button><button class="go" data-do="daily" data-game="${r.game}" style="background:var(--ivory)">Daily</button></div>`;
}
addEventListener('keydown', (e) => {
  if (!s || typing() !== 'five' || book || define.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^[a-z]$/i.test(e.key)) typeGuess(five.typed + e.key.toLowerCase());
  else if (e.key === 'Backspace') typeGuess(five.typed.slice(0, -1));
  else if (e.key === 'Enter' && !e.target.closest?.('button')) sendGuess();
  else return;
  e.preventDefault();
});

/* ---- Crosspatch ---- */
function tiles() {
  app.className = '';
  const on = starting() ? GAMES.find((g) => g.id === (s.round.game || 'cubes')) : null;
  const join = on ? `<button class="go" data-do="pick" data-game="${on.id}">A ${on.name} round is on. Join</button>` : '';
  tileScreen(app, { s, send, code, join, level: levelCard() });
}

/* ---- stats ---- */
const badge = (id) => ACHIEVEMENTS.find((a) => a.id === id);
function statsCards() {
  const g = s.records;
  const figure = (n, label) => `<div><b>${n}</b><span>${label}</span></div>`;
  const player = (p) => {
    const t = p.stats;
    const next = ACHIEVEMENTS.find((a) => !p.badges.includes(a.id));
    return `<div class="player"><h3>${esc(p.name)}</h3>
      <div class="figures">${figure(p.wins, 'wins')}${figure(p.points, 'points')}${figure(t.rounds, 'rounds')}${figure(t.words, 'words')}${figure(t.best, 'best round')}${figure(t.big, `${BIG}+ letters`)}</div>
      ${t.longest ? `<p>Longest word: <b>${esc(t.longest)}</b></p>` : ''}
      <div class="badges">${p.badges.map((id) => `<span title="${esc(badge(id).how)}">${esc(badge(id).name)}</span>`).join('')}</div>
      ${next ? `<p class="note">Next: ${esc(next.name)}. ${esc(next.how)}.</p>` : ''}</div>`;
  };
  return `<section class="card"><h2>Group stats</h2>
      <div class="figures">${figure(g.rounds, 'rounds')}${figure(g.words, 'words found')}${figure(g.best?.points || 0, g.best ? `best round, ${esc(g.best.name)}` : 'best round')}</div>
      ${g.longest ? `<p>Longest word ever: <b>${esc(g.longest.w)}</b> (${esc(g.longest.name)})</p>` : '<p class="note">Play a round to set the first record.</p>'}</section>
    <section class="card"><h2>Word Cubes players</h2>${[...s.players].sort((a, b) => b.wins - a.wins || b.points - a.points).map(player).join('')}</section>`;
}
// The cubes as they lay, to look over once the round is done.
const finalBoard = (board) => `<div class="final" style="--n:${Math.sqrt(board.length)}" role="img" aria-label="The board: ${board.join(' ')}">${board.map((t) => `<span>${t === 'qu' ? 'Qu' : t.toUpperCase()}</span>`).join('')}</div>`;
function longestCard(r) {
  const who = (ids) => ids.map((id) => s.players.find((p) => p.id === id)?.name).filter(Boolean).join(', ');
  return r.longest.length ? `<section class="card"><h2>Longest words on this board</h2><ul class="longest">${r.longest.map((x) => `<li class="${x.by.length ? 'hit' : ''}"><b>${esc(x.w)}</b><em>${x.w.length} letters${x.everyday ? '' : ', unusual'}</em><span>${x.by.length ? `Found by ${esc(who(x.by))}` : 'Nobody found it'}</span></li>`).join('')}</ul></section>` : '';
}
function newBadges() {
  const got = s.players.filter((p) => p.fresh.length);
  return got.length ? `<div class="unlocked" role="status">${got.map((p) => `<p><b>${esc(p.name)}</b> earned ${p.fresh.map((id) => `<span>${esc(badge(id).name)}</span>`).join(' ')}</p>`).join('')}</div>` : '';
}

/* ---- clock ---- */
function tick() {
  if (!s) return;
  if (s.phase === 'countdown' && $('n')) $('n').textContent = Math.min(3, Math.max(1, Math.ceil((s.round.startsAt - serverNow()) / 1000)));
  if (s.phase === 'playing' && $('clock')) {
    const { startsAt, endsAt } = s.round;
    const left = Math.max(0, endsAt - serverNow());
    const sec = Math.ceil(left / 1000);
    $('clock').textContent = left ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : 'Time!';
    $('clock').className = sec <= 10 ? 'low' : '';
    $('left').style.transform = `scaleX(${left / (endsAt - startsAt)})`;
  }
}
setInterval(tick, 200);
let lock = null;
async function keepAwake() { try { if (!lock || lock.released) lock = await navigator.wakeLock.request('screen'); } catch { /* needs https */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && s?.phase === 'playing') keepAwake(); });

/* ---- dictionary screen ---- */
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : null);
const library = () => (bookCode ? groupDictionary(bookCode) : localDictionary);
function closeDialogs() { if (define.open) define.close(); }
// Someone else added the word while this form was waiting to.
function closeStale() { if (define.open && define.dataset.mode === 'add' && s?.changes.added.includes(define.dataset.word)) define.close(); }

async function openDictionary(d) {
  bookCode = PREVIEW ? null : d?.code || code;
  let changes;
  try { changes = await library().changes(); } catch (e) {
    if (e.message === 'no-room') forgetGroup(bookCode);
    error = REFUSED[e.message] || 'The dictionary did not load. Check your connection and try again.';
    return conn ? null : home();
  }
  if (s && (s.phase === 'countdown' || s.phase === 'playing')) return;
  book = s ? s.changes : changes;
  shown = 'dictionary';
  app.className = '';
  app.innerHTML = `
    <div class="row between"><h1>${bookCode ? 'Group dictionary' : 'Practice dictionary'}</h1><button class="quiet" data-do="dict-close">Back</button></div>
    <p class="note">${bookCode ? `For group ${bookCode} only. It lasts from game to game.` : 'These practice changes stay on this phone.'}</p>
    <form id="dict-form" class="card">
      <div><label for="dict-word">Look up or add a word</label><div class="row"><input id="dict-word" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="25"><button>Check</button></div></div>
      <div id="dict-answer" aria-live="polite"></div>
    </form>
    <div id="dict-lists"></div>`;
  $('dict-form').onsubmit = async (e) => {
    e.preventDefault();
    lookUp($('dict-word').value);
  };
  dictLists();
  scrollTo(0, 0);
}
async function lookUp(value) {
  try { answer(await library().lookup(value)); } catch { $('dict-answer').textContent = 'Could not check that. Try again.'; }
}
function answer({ word, allowed, isNew }) {
  const box = $('dict-answer');
  if (!box) return;
  box.innerHTML = word.length < 3 ? '<p>Words need at least 3 letters, a to z.</p>' : `<div class="row between"><span><b>${esc(word)}</b> ${allowed ? 'counts' : 'does not count'}</span><button type="button" data-do="${allowed ? 'take' : isNew ? 'define' : 'put'}" data-w="${esc(word)}">${allowed ? 'Remove' : isNew ? 'Define and add' : 'Put back'}</button></div>`;
}
function dictLists() {
  if (!book || !$('dict-lists')) return;
  const by = (d) => (d?.by ? ` <em>${esc(d.by)}${d.at ? ', ' + new Date(d.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''}</em>` : '');
  const added = book.added.map((w) => {
    const d = own(book.definitions, w);
    return `<li><span>${esc(w)}<small>${d ? esc(d.text) + by(d) : 'No definition yet'}</small></span><div class="row"><button class="quiet" data-do="edit" data-w="${esc(w)}">${d ? 'Edit' : 'Define'}</button><button class="quiet" data-do="take" data-w="${esc(w)}">Remove</button></div></li>`;
  });
  const removed = book.removed.map((w) => `<li><span>${esc(w)}</span><button class="quiet" data-do="put" data-w="${esc(w)}">Put back</button></li>`);
  const section = (title, items, none) => `<section class="card"><h2>${title} (${items.length})</h2>${items.length ? `<ul>${items.join('')}</ul>` : `<p class="note">${none}</p>`}</section>`;
  $('dict-lists').innerHTML = section('Added words', added, 'None yet. Look up a word above to add it.') + section('Removed words', removed, 'None yet.');
}
async function change(word, allowed, definition) {
  const changes = await library().set(word, allowed, definition, me.name || 'Someone');
  if (!book) return;
  book = changes;
  dictLists();
  if ($('dict-answer')?.textContent) lookUp(word);
}

function openDefine(word, mode = 'add') {
  define.dataset.word = word;
  define.dataset.mode = mode;
  $('define-word').textContent = word;
  $('define-text').value = own(drafts, word) ?? (mode === 'edit' ? own(book?.definitions, word)?.text || '' : '');
  $('define-why').textContent = mode === 'edit' ? 'This replaces the definition everyone sees.' : 'Define it and it goes in the dictionary.';
  $('define-save').textContent = mode === 'edit' ? 'Save definition' : 'Add word';
  $('define-error').hidden = true;
  define.showModal();
  $('define-text').focus();
}
function defineError(text = 'Say what the word means. Without a definition it can’t be added.') {
  $('define-error').textContent = text;
  $('define-error').hidden = false;
  $('define-text').focus();
}
$('define-text').oninput = (e) => { drafts[define.dataset.word] = e.target.value; $('define-error').hidden = true; };
$('define-form').onsubmit = async (e) => {
  e.preventDefault();
  const { word } = define.dataset;
  const definition = $('define-text').value;
  if (!defines(word, definition)) return defineError();
  if (!book) return send({ t: 'dict', word, allowed: true, definition });
  try {
    await change(word, true, definition);
    delete drafts[word];
    define.close();
  } catch { defineError('That did not save. Try again.'); }
};

/* ---- buttons ---- */
const DO = {
  ...Object.fromEntries(Object.entries(TILE_DO).map(([k, f]) => [k, (d, b) => { f(d, b, { s, send, code }); if (at === 'tiles') tiles(); }])),
  ...Object.fromEntries(Object.entries(TILE_TAPS).map(([k, f]) => [k, (d, b) => f(d, b, { s, send, code })])),
  // Picking a game whose round is going joins it.
  pick: (d) => { tab = 'daily'; at = d.game !== 'cubes' && starting() && s.round.game === d.game ? 'round' : d.game; render(); scrollTo(0, 0); },
  daily: (d) => { tab = 'daily'; at = d.game; render(); scrollTo(0, 0); },
  tab: (d) => { tab = d.v; render(); },
  key: (d) => typeGuess(five.typed + d.c),
  unkey: () => typeGuess(five.typed.slice(0, -1)),
  guess: sendGuess,
  letter: (d) => spell(typed + d.c),
  rub: () => spell(typed.slice(0, -1)),
  shuffle: () => { shuffled.outer.sort(() => Math.random() - 0.5); honeycomb(); },
  enter: enterWord,
  games: () => { asked = null; at = 'games'; tab = 'daily'; render(); scrollTo(0, 0); },
  start: (d) => { asked = null; send({ t: 'start', game: d.game || 'cubes' }); },
  lobby: () => { asked = null; send({ t: 'lobby' }); },
  open: (d) => {
    me.name = $('name').value.trim();
    store.set('me', me);
    if (!me.name) { error = REFUSED['need-name']; home(); return $('name').focus(); }
    enter(d.code);
  },
  forget: (d, b) => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to forget'; return; }
    forgetGroup(d.code);
    if (store.get('room') === d.code) store.set('room', null);
    home();
  },
  leave: () => { store.set('room', null); history.replaceState(null, '', location.pathname); leave(); home(); },
  remove: (d, b) => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again: erases their stats'; return; }
    send({ t: 'remove', id: d.id });
  },
  done: () => send({ t: 'done', on: !s.round.done[s.you] }),
  host: (d, b) => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to hand over'; return; }
    send({ t: 'host', id: d.id });
  },
  set: (d) => send({ t: 'settings', settings: { [d.k]: JSON.parse(d.v) } }),
  define: (d) => openDefine(d.w),
  'define-close': () => define.close(),
  ask: (d) => { if (!s.changes.removed.includes(d.w) && Object.values(s.round.scores).some((p) => p.words.some((x) => x.w === d.w && x.status === 'no'))) return openDefine(d.w); asked = asked?.w === d.w && asked.at === d.at ? null : { w: d.w, at: d.at }; results(); },
  fix: (d) => { send({ t: 'dict', word: d.w, allowed: !!d.on }); asked = null; },
  edit: (d) => openDefine(d.w, 'edit'),
  put: (d) => change(d.w, true).catch(() => {}),
  // Removing a family word loses its definition, so it takes two taps.
  take: (d, b) => {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to remove'; return; }
    delete drafts[d.w];
    change(d.w, false).catch(() => { b.textContent = 'Did not save'; });
  },
  'dict-open': openDictionary,
  'dict-close': () => { book = null; if (s) render(); else home(); },
  share: async (d, b) => {
    const url = location.origin + location.pathname + '?room=' + code;
    try {
      if (navigator.share) return await navigator.share({ title: 'WordPlay', text: 'Join our word game', url });
      await navigator.clipboard.writeText(url);
      b.textContent = 'Copied';
    } catch (e) { if (e?.name !== 'AbortError') b.textContent = 'Copy the link below'; }
  },
};
document.addEventListener('click', (e) => { const b = e.target.closest('[data-do]'); if (b) DO[b.dataset.do]?.(b.dataset, b); });

/* ---- start ---- */
const invited = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8);
const last = invited || store.get('room');
if (!PREVIEW && last && me.name) enter(last);
else home(PREVIEW ? '' : invited);
