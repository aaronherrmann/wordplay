// The Cloudflare version, run locally by Wrangler, with simulated phones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { solve } from '../public/core/board.js';
import { WordList } from '../public/core/words.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const common = new WordList(fs.readFileSync(path.join(root, 'public/words/common.txt'), 'utf8'));
const PORT = 18787;
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(store) {
  const child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', store, '--inspector-port', '0'],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const stop = async () => {
    const gone = new Promise((r) => child.once('exit', r));
    try { process.kill(-child.pid, 'SIGKILL'); } catch { return; }
    await gone;
    await sleep(500);
  };
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return { stop, log: () => log }; } catch { /* not up yet */ }
    await sleep(100);
  }
  await stop();
  throw new Error('wrangler did not start:\n' + log);
}

const phone = (code, name) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws?room=${code}`);
  const p = { ws, seen: [], state: null, send: (m) => ws.send(JSON.stringify(m)) };
  p.until = async (ok, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (ok(p)) return p; await sleep(10); }
    throw new Error(`${name} timed out in ${p.state?.phase}`);
  };
  ws.on('message', (d) => { const m = JSON.parse(d); p.seen.push(m); if (m.t === 'state') p.state = m; });
  ws.on('error', reject);
  ws.on('open', () => { p.send({ t: 'hello', token: 'token-' + name, name }); resolve(p); });
});

test('groups, a round, a restart and the dictionary on Cloudflare', { timeout: 90000 }, async () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'wpcf-'));
  let srv = await start(store);
  try {
    const create = async () => (await (await fetch(base + '/api/rooms', { method: 'POST' })).json()).code;
    const dict = (code, body, type = 'application/json') => fetch(`${base}/api/groups/${code}/dictionary`, body && { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });
    for (const f of ['/', '/app.js', '/core/room.js', '/words/full.txt', '/bots.js']) assert.equal((await fetch(base + f)).status, 200, f);
    for (const f of ['/worker/index.js', '/server.js', '/package.json', '/api/groups', '/words/wow24.txt']) assert.equal((await fetch(base + f)).status, 404, f);

    const family = await create();
    const friends = await create();
    assert.match(family, /^[A-Z]{8}$/);
    for (const code of ['ZZZZZZZZ', 'nope']) {
      const lost = await phone(code, 'Lost');
      await lost.until((p) => p.seen.some((m) => m.why === 'no-room'));
    }
    assert.equal((await dict('ZZZZZZZZ')).status, 404);

    let all = await Promise.all(['Ann', 'Ben', 'Cat', 'Gran'].map((n) => phone(family, n)));
    const eli = await phone(friends, 'Eli');
    await all[0].until((p) => p.state?.players.filter((x) => x.online).length === 4);
    all[0].send({ t: 'start' });
    await Promise.all(all.map((p) => p.until((x) => x.state.phase === 'playing')));
    const board = all[0].state.round.board;
    const found = [...solve(board, common).entries()].slice(0, 6);
    all.forEach((p, i) => found.slice(0, 2 + i).forEach(([, at], n) => p.send({ t: 'word', n, round: 1, path: at })));
    await all[3].until((p) => p.state.round.mine.length === 5);

    // The server goes away mid-round and comes back.
    await srv.stop();
    srv = await start(store);
    all = await Promise.all(['Ann', 'Ben', 'Cat', 'Gran'].map((n) => phone(family, n)));
    await all[3].until((p) => p.state?.round?.mine?.length === 5);
    assert.deepEqual(all[3].state.round.board, board);
    await all[0].until((p) => p.state.players.every((x) => x.online));
    for (const p of all) p.send({ t: 'done', on: true });
    await Promise.all(all.map((p) => p.until((x) => x.state.phase === 'results')));

    const thud = { word: 'blorf', allowed: true, definition: 'A soft thud', by: 'Gran' };
    assert.equal((await dict(family, { word: 'blorf', allowed: true })).status, 400);
    assert.equal((await dict(family, thud, 'text/plain')).status, 405);
    assert.equal((await dict(family, thud)).status, 200);
    await all[0].until((p) => p.state.changes.added.includes('blorf'));
    assert.deepEqual((await (await dict(friends)).json()).added, []);

    // A phone that locks goes silent without saying goodbye, and is marked away.
    const beat = setInterval(() => all.slice(0, 3).forEach((p) => p.send({ t: 'ping' })), 5000);
    await all[0].until((p) => p.state.players.find((x) => x.name === 'Gran').online === false, 40000);
    clearInterval(beat);

    await srv.stop();
    srv = await start(store);
    assert.equal((await (await dict(family)).json()).definitions.blorf.text, 'A soft thud');
    assert.ok(eli);
  } finally {
    await srv.stop();
  }
});
