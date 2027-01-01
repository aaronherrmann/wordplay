// The game on Cloudflare: static files from public/, and one Durable Object for each group.
// The object holds the group's live game and keeps its players, scores and dictionary.
import { DurableObject } from 'cloudflare:workers';
import { WordList, cleanWord } from '../public/core/words.js';
import { Room, newRoomState } from '../public/core/room.js';
import { Hub } from '../public/core/hub.js';
import FULL from '../words/wow24.txt'; // bundled with the server, not served to browsers

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so codes never spell anything
const CODE = /^[A-Z]{8}$/;
const QUIET_LIMIT = 25000; // pages ping every 8 seconds; a locked phone just goes silent

const json = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

// Read once and shared by every group running alongside.
let lists = null;
const words = (env) => (lists ||= env.ASSETS.fetch('https://assets.local/words/common.txt').then(async (r) => {
  if (!r.ok) throw new Error('word list missing: common');
  return [new WordList(FULL), new WordList(await r.text())];
}).catch((e) => { lists = null; throw e; }));

export class Group extends DurableObject {
  hub = null;
  sockets = new Map(); // socket: {conn, heard}
  sweeper = null;

  // Nothing is stored for a code until create() says so.
  async create() {
    if (await this.ctx.storage.get('state')) return false;
    await this.ctx.storage.put('state', newRoomState());
    return true;
  }

  async load() {
    if (this.hub) return this.hub;
    const [full, common] = await words(this.env);
    const state = await this.ctx.storage.get('state');
    if (!state || this.hub) return this.hub;
    const room = new Room({ state, full, common });
    this.hub = new Hub(room, { onChange: () => this.ctx.storage.put('state', room.state) });
    room.dictionary.onChange = () => this.hub.changed();
    return this.hub;
  }

  async lookup(word) {
    const hub = await this.load();
    if (!hub) return { status: 404, body: { error: 'no-room' } };
    const { dictionary } = hub.room;
    const w = cleanWord(word);
    return { status: 200, body: w ? { word: w, allowed: w.length >= 3 && dictionary.has(w), isNew: dictionary.isNew(w) } : dictionary.changes };
  }

  async change({ word, allowed, definition, by }) {
    const hub = await this.load();
    if (!hub) return { status: 404, body: { error: 'no-room' } };
    const { dictionary } = hub.room;
    const w = cleanWord(word);
    if (w.length < 3) return { status: 400, body: { error: 'short' } };
    if (!dictionary.set(w, !!allowed, definition, by)) return { status: 400, body: { error: 'undefined-word' } };
    return { status: 200, body: dictionary.changes };
  }

  // A player's live connection.
  async fetch() {
    const hub = await this.load();
    if (!hub) return refuse('no-room');
    const [client, socket] = Object.values(new WebSocketPair());
    socket.accept();
    const entry = { heard: Date.now(), conn: { send: (x) => { try { socket.send(JSON.stringify(x)); } catch { /* gone */ } } } };
    this.sockets.set(socket, entry);
    socket.addEventListener('message', (e) => {
      entry.heard = Date.now();
      if (typeof e.data !== 'string' || e.data.length > 4096) return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (!m || typeof m !== 'object') return;
      // One odd message must never take the game down for everyone else.
      try { hub.message(entry.conn, m); } catch (err) { console.error('message failed', err); }
    });
    socket.addEventListener('close', () => this.drop(socket));
    socket.addEventListener('error', () => this.drop(socket));
    this.sweeper ||= setInterval(() => {
      for (const [s, x] of this.sockets) if (Date.now() - x.heard > QUIET_LIMIT) this.drop(s);
    }, 5000);
    return new Response(null, { status: 101, webSocket: client });
  }

  drop(socket) {
    const entry = this.sockets.get(socket);
    if (!entry) return;
    this.sockets.delete(socket);
    try { socket.close(1000); } catch { /* already closed */ }
    this.hub.close(entry.conn);
    if (!this.sockets.size) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }
}

// Told over the socket, because a page cannot read why a connection failed.
function refuse(why) {
  const [client, socket] = Object.values(new WebSocketPair());
  socket.accept();
  socket.send(JSON.stringify({ t: 'refused', why }));
  socket.close(1000);
  return new Response(null, { status: 101, webSocket: client });
}

const newCode = () => Array.from(crypto.getRandomValues(new Uint32Array(8)), (n) => LETTERS[n % LETTERS.length]).join('');

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const group = (code) => env.GROUPS.getByName(code);
    if (url.pathname === '/api/health') return json(200, { ok: true });
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      for (let i = 0; i < 3; i++) {
        const code = newCode();
        if (await group(code).create()) return json(201, { code });
      }
      return json(503, { error: 'try-again' });
    }
    if (url.pathname === '/api/ws') {
      if (request.headers.get('upgrade') !== 'websocket') return json(426, { error: 'websocket-only' });
      const code = (url.searchParams.get('room') || '').toUpperCase();
      return CODE.test(code) ? group(code).fetch(request) : refuse('no-room');
    }
    const found = /^\/api\/groups\/([A-Za-z]+)\/dictionary$/.exec(url.pathname);
    if (found) {
      const code = found[1].toUpperCase();
      if (!CODE.test(code)) return json(404, { error: 'no-room' });
      let result;
      if (request.method === 'GET') result = await group(code).lookup(url.searchParams.get('word'));
      else {
        // Requiring a JSON content type stops other websites posting here from a visitor's browser.
        if (request.method !== 'POST' || !/^application\/json/.test(request.headers.get('content-type') || '')) return json(405, { error: 'not-allowed' });
        const text = await request.text();
        let m;
        try { m = text.length <= 2000 && JSON.parse(text); } catch { m = null; }
        if (!m || typeof m !== 'object') return json(400, { error: 'bad-request' });
        result = await group(code).change(m);
      }
      return json(result.status, result.body);
    }
    return new Response('Not found', { status: 404 });
  },
};
