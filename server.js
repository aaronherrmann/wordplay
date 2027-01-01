// Serves the game and runs the rooms. One Node process, one JSON file per room.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { WordList, cleanWord, emptyChanges, mergeChanges } from './public/core/words.js';
import { Room, newRoomState } from './public/core/room.js';
import { Hub } from './public/core/hub.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so codes never spell anything
const CODE = /^(?:[A-Z]{8}|[A-Z]{6})$/; // 6: games started before groups
const CODE_LENGTH = 8;
const MISSES = 30; // wrong codes allowed from one address in 10 minutes
const MAX_ROOMS = 200;

// saveMs: how long to gather changes before writing. Cloud storage allows about one write a second per file.
export function startServer({ port = 8080, dataDir = './data', now, random, saveMs = 300 } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const read = (...at) => new WordList(fs.readFileSync(path.join(...at), 'utf8'));
  const full = read(ROOT, '..', 'words', 'wow24.txt'); // outside public/, so it is not served
  const common = read(ROOT, 'words', 'common.txt');
  const hubs = new Map();
  const fileFor = (code) => path.join(dataDir, code + '.json');

  // Each code is a group with its own players and dictionary, kept in its own file.
  const writeJson = (file, x) => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(x));
    fs.renameSync(file + '.tmp', file);
  };
  const roomFiles = () => fs.readdirSync(dataDir).filter((f) => f.endsWith('.json') && CODE.test(f.slice(0, -5))).map((f) => path.join(dataDir, f));

  // v0.3 kept one dictionary for the whole server. Hand it to the games that exist,
  // or to the first group created if there are none yet.
  const oldFile = path.join(dataDir, 'dictionary.json');
  let seed = fs.existsSync(oldFile) ? JSON.parse(fs.readFileSync(oldFile, 'utf8')) : null;
  const withSeed = (changes) => mergeChanges(mergeChanges(emptyChanges(), changes), seed);
  const retireSeed = () => {
    fs.renameSync(oldFile, oldFile + '.migrated');
    seed = null;
  };
  if (seed && roomFiles().length) {
    for (const f of roomFiles()) {
      const state = JSON.parse(fs.readFileSync(f, 'utf8'));
      writeJson(f, { ...state, changes: withSeed(state.changes) });
    }
    retireSeed();
  }

  const open = (code, state) => {
    const file = fileFor(code);
    let pending = null;
    const save = () => {
      pending = null;
      writeJson(file, hub.room.state);
    };
    const room = new Room({ state, full, common, now, random });
    const hub = new Hub(room, { onChange: () => { pending ||= setTimeout(save, saveMs); } });
    hub.flush = () => { if (pending) { clearTimeout(pending); save(); } };
    room.dictionary.onChange = () => hub.changed();
    hubs.set(code, hub);
    return hub;
  };
  const getHub = (code) => {
    if (!CODE.test(code)) return null;
    if (hubs.has(code)) return hubs.get(code);
    if (!fs.existsSync(fileFor(code))) return null;
    return open(code, JSON.parse(fs.readFileSync(fileFor(code), 'utf8')));
  };

  // Knowing a code is what lets you into a group, so slow down anyone guessing.
  const misses = new Map();
  const find = (req, code) => {
    // Behind a reverse proxy the caller is the last address it added.
    const who = String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() || req.socket.remoteAddress;
    let m = misses.get(who);
    if (m && Date.now() - m.since > 600000) m = null;
    if (m?.n >= MISSES) return { slow: true };
    const hub = getHub(code);
    if (!hub) {
      if (misses.size > 5000) misses.clear();
      misses.set(who, { n: (m?.n || 0) + 1, since: m?.since || Date.now() });
    }
    return { hub };
  };

  // Static files are read and compressed once.
  const files = new Map();
  for (const f of fs.readdirSync(ROOT, { recursive: true })) {
    const full = path.join(ROOT, f);
    if (!fs.statSync(full).isFile()) continue;
    const body = fs.readFileSync(full);
    files.set('/' + f.split(path.sep).join('/'), {
      type: TYPES[path.extname(f)] || 'application/octet-stream', body, gz: zlib.gzipSync(body),
      etag: '"' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 16) + '"',
    });
  }
  files.set('/', files.get('/index.html'));

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, x) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(x));
    if (url.pathname === '/api/health') return json(200, { ok: true });
    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      if (roomFiles().length >= MAX_ROOMS) return json(503, { error: 'too-many-rooms' });
      let code;
      do code = Array.from({ length: CODE_LENGTH }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join(''); while (getHub(code));
      const state = newRoomState();
      if (seed) state.changes = withSeed(state.changes);
      const hub = open(code, state);
      hub.onChange();
      hub.flush();
      if (seed) retireSeed();
      return json(201, { code });
    }
    const group = /^\/api\/groups\/([A-Za-z]+)\/dictionary$/.exec(url.pathname);
    if (group) {
      const { hub, slow } = find(req, group[1].toUpperCase());
      if (slow) return json(429, { error: 'slow-down' });
      if (!hub) return json(404, { error: 'no-room' });
      const { dictionary } = hub.room;
      if (req.method === 'GET') {
        const w = cleanWord(url.searchParams.get('word'));
        return json(200, w ? { word: w, allowed: w.length >= 3 && dictionary.has(w), isNew: dictionary.isNew(w) } : dictionary.changes);
      }
      // Requiring a JSON content type stops other websites posting here from a visitor's browser.
      if (req.method !== 'POST' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(405, { error: 'not-allowed' });
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 2000) req.destroy(); });
      req.on('end', () => {
        try {
          const m = JSON.parse(body);
          const w = cleanWord(m.word);
          if (w.length < 3) return json(400, { error: 'short' });
          if (!dictionary.set(w, !!m.allowed, m.definition, m.by)) return json(400, { error: 'undefined-word' });
          hub.flush();
          json(200, dictionary.changes);
        } catch (err) {
          console.error('dictionary change failed', err);
          json(400, { error: 'bad-request' });
        }
      });
      return;
    }
    const f = files.get(url.pathname);
    if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) return res.writeHead(404).end('Not found');
    const headers = { 'content-type': f.type + (f.type.startsWith('image') ? '' : '; charset=utf-8'), etag: f.etag, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' };
    if (req.headers['if-none-match'] === f.etag) return res.writeHead(304, headers).end();
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, gzip ? { ...headers, 'content-encoding': 'gzip' } : headers);
    res.end(req.method === 'HEAD' ? undefined : gzip ? f.gz : f.body);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/api/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const { hub, slow } = find(req, (url.searchParams.get('room') || '').toUpperCase());
      const conn = { send: (x) => ws.readyState === 1 && ws.send(JSON.stringify(x)) };
      ws.on('error', () => {});
      if (!hub) {
        conn.send({ t: 'refused', why: slow ? 'slow-down' : 'no-room' });
        return ws.close();
      }
      ws.alive = true;
      ws.on('pong', () => { ws.alive = true; });
      ws.on('message', (data) => {
        let m;
        try { m = JSON.parse(data); } catch { return; }
        ws.alive = true;
        if (!m || typeof m !== 'object') return;
        // One odd message must never take the game down for everyone else.
        try { hub.message(conn, m); } catch (err) { console.error('message failed', err); }
      });
      ws.on('close', () => hub.close(conn));
    });
  });
  // A phone that locks or loses signal never says goodbye, so check for it.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 10000);

  const flush = () => { for (const h of hubs.values()) h.flush(); };
  const stop = () => new Promise((resolve) => {
    clearInterval(beat);
    for (const h of hubs.values()) { h.flush(); clearTimeout(h.timer); }
    for (const ws of wss.clients) ws.terminate();
    server.close(resolve);
  });
  return new Promise((resolve) => server.listen(port, () => resolve({ port: server.address().port, stop, flush, hubs })));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startServer({ port: Number(process.env.PORT || 8080), dataDir: process.env.DATA_DIR || './data', saveMs: Number(process.env.SAVE_MS || 300) });
  console.log(`WordPlay is running on port ${s.port}`);
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { await s.stop(); process.exit(0); });
}
