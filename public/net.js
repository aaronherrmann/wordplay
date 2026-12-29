// Two ways to reach a room, with the same shape: {send(message), close()}.
import { WordList, Dictionary, cleanWord, emptyChanges, mergeChanges } from './core/words.js';
import { Room, newRoomState } from './core/room.js';
import { Hub } from './core/hub.js';
import { solve } from './core/board.js';

export const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('wordplay.' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('wordplay.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// A live room on the server. Reconnects by itself, since iPhones drop the line when locked.
// A forgotten tab hangs up, so it does not keep a paid cloud server running.
const HIDDEN_LIMIT = 2 * 60000;
const IDLE_LIMIT = 30 * 60000;
export function live(code, hello, { onMessage, onStatus }) {
  let ws, timer, watchdog, closed = false, tries = 0;
  let parked = false, used = Date.now(), hiddenAt = 0;
  const url = new URL('api/ws?room=' + code, location.href);
  url.protocol = url.protocol.replace('http', 'ws');
  const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
  const connect = () => {
    clearTimeout(timer);
    const mine = (ws = new WebSocket(url));
    ws.onopen = () => { tries = 0; send({ t: 'hello', ...hello() }); };
    ws.onmessage = (e) => {
      if (mine !== ws) return;
      clearTimeout(watchdog);
      watchdog = null;
      onStatus(true);
      onMessage(JSON.parse(e.data));
    };
    ws.onclose = () => { if (mine === ws) lost(); };
  };
  const lost = () => {
    if (closed || parked) return;
    onStatus(false);
    clearTimeout(timer);
    timer = setTimeout(connect, Math.min(4000, 400 * 2 ** tries++));
  };
  const park = () => {
    parked = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
    watchdog = null;
    onStatus(false, 'Paused. Tap to come back.');
    ws.close();
  };
  const wake = () => {
    used = Date.now();
    if (!parked || closed || document.hidden) return;
    parked = false;
    connect();
  };
  const seen = () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    hiddenAt = 0;
    wake();
    check();
  };
  const check = () => {
    if (closed || parked) return;
    if (Date.now() - used > IDLE_LIMIT || (hiddenAt && Date.now() - hiddenAt > HIDDEN_LIMIT)) return park();
    // A background tab still says it is there; a locked phone cannot, and the server notices.
    if (document.hidden) return send({ t: 'ping' });
    if (ws.readyState > 1) return connect();
    send({ t: 'ping' });
    watchdog ??= setTimeout(() => { watchdog = null; const old = ws; connect(); old.close(); }, 3000);
  };
  document.addEventListener('visibilitychange', seen);
  addEventListener('online', check);
  addEventListener('pointerdown', wake);
  addEventListener('keydown', wake);
  const beat = setInterval(check, 8000);
  connect();
  return { send, close() { closed = true; clearInterval(beat); clearTimeout(timer); clearTimeout(watchdog); document.removeEventListener('visibilitychange', seen); removeEventListener('online', check); removeEventListener('pointerdown', wake); removeEventListener('keydown', wake); ws.close(); } };
}

/* A dictionary: {changes(), lookup(word), set(word, allowed, definition, by)}. */
async function ask(url, options) {
  const r = await fetch(url, options);
  const x = await r.json();
  if (!r.ok) throw new Error(x.error);
  return x;
}
export const groupDictionary = (code) => {
  const url = `api/groups/${code}/dictionary`;
  return {
    changes: () => ask(url),
    lookup: (word) => ask(url + '?word=' + encodeURIComponent(cleanWord(word))),
    set: (word, allowed, definition, by) => ask(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ word, allowed, definition, by }) }),
  };
};

const load = async (f) => {
  const r = await fetch('words/' + f);
  if (!r.ok) throw new Error('words');
  return new WordList(await r.text());
};

// Practice keeps its own copy in this browser, shared with the practice room.
let loading = null;
let onLocalChange = () => {};
function localStore() {
  return (loading ||= load('full.txt').then((full) => {
    const changes = mergeChanges(emptyChanges(), store.get('practice')?.changes);
    mergeChanges(changes, store.get('dictionary'));
    const dictionary = new Dictionary(full, changes);
    dictionary.onChange = () => { store.set('dictionary', changes); onLocalChange(); };
    store.set('dictionary', changes);
    return dictionary;
  }).catch((e) => { loading = null; throw e; }));
}
export const localDictionary = {
  changes: async () => structuredClone((await localStore()).changes),
  async lookup(word) {
    const d = await localStore();
    const w = cleanWord(word);
    return { word: w, allowed: w.length >= 3 && d.has(w), isNew: d.isNew(w) };
  },
  async set(word, allowed, definition, by) {
    const d = await localStore();
    if (!d.set(cleanWord(word), allowed, definition, by)) throw new Error('undefined-word');
    return structuredClone(d.changes);
  },
};

// The same room running inside this page, against two computer players.
export async function practice(hello, { onMessage }) {
  const [dictionary, common] = await Promise.all([localStore(), load('common.txt')]);
  const saved = store.get('practice');
  const room = new Room({ dictionary, common, state: saved?.v === 1 ? saved : newRoomState() });
  const hub = new Hub(room, { onChange: () => store.set('practice', room.state) });
  onLocalChange = () => hub.changed();
  const bots = [['Pip', 7000], ['Dot', 10000]].map(([name, pace]) => {
    let round = 0, timers = [];
    const conn = {
      send(v) {
        if (v.t !== 'state' || v.phase !== 'playing' || round === v.rounds) return;
        round = v.rounds;
        timers.forEach(clearTimeout);
        const words = [...solve(v.round.board, common, v.round.minLength).entries()].filter(([w]) => w.length < 7);
        timers = [];
        for (let at = 2500 + Math.random() * pace; at < v.round.endsAt - v.now && words.length; at += pace * (0.4 + Math.random() * 1.2)) {
          const [[, path]] = words.splice(Math.floor(Math.random() * words.length), 1);
          timers.push(setTimeout(() => hub.message(conn, { t: 'word', n: 0, round, path }), at));
        }
      },
    };
    return { conn, name };
  });
  for (const b of bots) hub.message(b.conn, { t: 'hello', token: 'computer-' + b.name, name: b.name });
  const me = { send: (m) => queueMicrotask(() => onMessage(structuredClone(m))) };
  hub.message(me, { t: 'hello', ...hello() });
  // The bots joined first, but the person practising runs the settings.
  room.state.host = Object.values(room.state.players).find((p) => !p.token.startsWith('computer-'))?.id;
  hub.changed();
  return { send: (m) => hub.message(me, m), close() { onLocalChange = () => {}; hub.close(me); clearTimeout(hub.timer); } };
}
