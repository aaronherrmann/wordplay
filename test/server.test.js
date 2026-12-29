// Four phones play a real round over real connections.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../server.js';
import { solve } from '../public/core/board.js';
import { WordList } from '../public/core/words.js';

const common = new WordList(fs.readFileSync(new URL('../public/words/common.txt', import.meta.url), 'utf8'));
const phone = (port, code, name) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws?room=${code}`);
  const p = { name, ws, seen: [], state: null, send: (m) => ws.send(JSON.stringify(m)) };
  p.until = async (ok, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (ok(p)) return p; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`${name} timed out in ${p.state?.phase}`);
  };
  ws.on('message', (d) => { const m = JSON.parse(d); p.seen.push(m); if (m.t === 'state') p.state = m; });
  ws.on('open', () => { p.send({ t: 'hello', token: 'token-' + name, name }); resolve(p); });
});

test('four players, a drop-out, a late word, a restart', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-'));
  let srv = await startServer({ port: 0, dataDir });
  const { code } = await (await fetch(`http://127.0.0.1:${srv.port}/api/rooms`, { method: 'POST' })).json();
  assert.match(code, /^[A-Z]{8}$/);

  const lost = await phone(srv.port, 'ZZZZZZ', 'Lost');
  await lost.until((p) => p.seen.some((m) => m.why === 'no-room'));

  const all = await Promise.all(['Ann', 'Ben', 'Cat', 'Gran'].map((n) => phone(srv.port, code, n)));
  await all[0].until((p) => p.state?.players.filter((x) => x.online).length === 4);
  all[0].send({ t: 'start' });
  all[1].send({ t: 'start' }); // two people press it at once: still one round
  await Promise.all(all.map((p) => p.until((x) => x.state.phase === 'playing')));
  assert.equal(all[0].state.rounds, 1);
  const board = all[0].state.round.board;
  for (const p of all) assert.deepEqual(p.state.round.board, board);

  const words = [...solve(board, common).entries()].slice(0, 8);
  all.forEach((p, i) => words.slice(0, 2 + i * 2).forEach(([, path], n) => p.send({ t: 'word', n, round: 1, path })));
  await all[3].until((p) => p.state.round.mine.length === 8);

  // Gran's phone locks and comes back with her words still there.
  all[3].ws.terminate();
  await all[0].until((p) => p.state.players.find((x) => x.name === 'Gran').online === false);
  all[3] = await phone(srv.port, code, 'Gran');
  await all[3].until((p) => p.state?.round?.mine?.length === 8);

  // The server restarts in the middle of the round.
  await srv.stop();
  srv = await startServer({ port: 0, dataDir });
  const back = await Promise.all(['Ann', 'Ben', 'Cat', 'Gran'].map((n) => phone(srv.port, code, n)));
  await back[3].until((p) => p.state?.round?.mine?.length === 8);
  await back[0].until((p) => p.state.players.every((x) => x.online));

  for (const p of back) p.send({ t: 'done', on: true });
  await Promise.all(back.map((p) => p.until((x) => x.state.phase === 'results')));
  const { scores } = back[0].state.round;
  const id = Object.fromEntries(back[0].state.players.map((p) => [p.name, p.id]));
  assert.equal(scores[id.Ann].total, 0, 'all of her words were shared');
  assert.equal(scores[id.Gran].words.filter((w) => w.status === 'ok').length, 2);
  assert.equal(scores[id.Gran].words.filter((w) => w.status === 'shared').length, 6);

  // Taking a word out re-scores for everyone, and is remembered.
  const own = scores[id.Gran].words.find((w) => w.status === 'ok');
  back[1].send({ t: 'dict', word: own.w, allowed: false });
  await back[2].until((p) => p.state.round.scores[id.Gran].total === scores[id.Gran].total - own.pts);
  await srv.stop();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, code + '.json'))).changes.removed, [own.w]);
});

test('junk from the network is ignored', async () => {
  const srv = await startServer({ port: 0, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wp-')) });
  const { code } = await (await fetch(`http://127.0.0.1:${srv.port}/api/rooms`, { method: 'POST' })).json();
  const p = await phone(srv.port, code, 'Ann');
  await p.until((x) => x.state);
  for (const m of ['{', 'null', '[]', '{"t":"word"}', '{"t":"settings"}', '{"t":"settings","settings":{"seconds":1e9}}', '{"t":"dict"}', '{"t":"remove","id":"__proto__"}', '{"t":"lookup","word":{}}']) p.ws.send(m);
  p.send({ t: 'start' });
  await p.until((x) => x.state.phase === 'playing');
  for (const path of [null, 'abc', [99], [0, 0], {}]) p.send({ t: 'word', n: 1, round: 1, path });
  await p.until((x) => x.seen.filter((m) => m.t === 'word').length === 6); // one from the lobby, five here
  assert.equal(p.state.settings.seconds, 180);
  for (const u of ['/../server.js', '/%2e%2e/package.json', '/data/x']) assert.equal((await fetch(`http://127.0.0.1:${srv.port}${u}`)).status, 404);
  await srv.stop();
});

const start = async (dataDir) => {
  const srv = await startServer({ port: 0, dataDir });
  srv.base = `http://127.0.0.1:${srv.port}/api/`;
  srv.group = async () => (await (await fetch(srv.base + 'rooms', { method: 'POST' })).json()).code;
  srv.words = async (code) => (await fetch(`${srv.base}groups/${code}/dictionary`)).json();
  srv.add = (code, body, headers = {}) => fetch(`${srv.base}groups/${code}/dictionary`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return srv;
};
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wp-'));
const thud = { word: 'blorf', allowed: true, definition: 'A soft thud', by: 'Gran' };

test('each code is its own group with its own dictionary', async () => {
  const dataDir = temp();
  let srv = await start(dataDir);
  const family = await srv.group();
  const friends = await srv.group();
  assert.match(family, /^[A-Z]{8}$/);
  const [gran, eli] = [await phone(srv.port, family, 'Gran'), await phone(srv.port, friends, 'Eli')];
  await gran.until((p) => p.state);
  await eli.until((p) => p.state);
  assert.equal((await srv.add(family, { word: 'blorf', allowed: true })).status, 400);
  assert.equal((await srv.add(family, thud, { 'content-type': 'text/plain' })).status, 405);
  assert.equal((await srv.add(family, thud)).status, 200);
  await gran.until((p) => p.state.changes.added.includes('blorf'));
  assert.deepEqual((await srv.words(friends)).added, []);
  assert.deepEqual(eli.state.changes.added, []);
  assert.deepEqual(eli.state.players.map((p) => p.name), ['Eli']);
  for (const url of ['dictionary', 'rooms', 'groups', 'groups/dictionary']) assert.equal((await fetch(srv.base + url)).status, 404, url);
  assert.equal((await fetch(`${srv.base}groups/ZZZZZZZZ/dictionary`)).status, 404);
  await srv.stop();
  srv = await start(dataDir);
  assert.equal((await srv.words(family)).definitions.blorf.text, 'A soft thud');
  await srv.stop();
});

test('guessing codes gets an address shut out, not everyone', async () => {
  const srv = await start(temp());
  const code = await srv.group();
  const get = (c, ip) => fetch(`${srv.base}groups/${c}/dictionary`, { headers: { 'x-forwarded-for': ip } }).then((r) => r.status);
  for (let i = 0; i < 30; i++) assert.equal(await get('ZZZZZZZZ', '1.1.1.1'), 404);
  assert.equal(await get(code, '1.1.1.1'), 429);
  assert.equal(await get(code, '2.2.2.2'), 200);
  await srv.stop();
});

test('words from the one shared dictionary of v0.3 are kept', async () => {
  const seed = { added: ['qqzz'], removed: ['cat'], definitions: { qqzz: { text: 'A made up word', by: 'Ann' } } };
  const room = { v: 1, phase: 'lobby', settings: { size: 4, seconds: 180, minLength: 3, cancelShared: true }, players: {}, round: null, rounds: 0 };
  // With a game already there, it gets the words.
  let dataDir = temp();
  fs.writeFileSync(path.join(dataDir, 'BBBBBB.json'), JSON.stringify(room));
  fs.writeFileSync(path.join(dataDir, 'dictionary.json'), JSON.stringify(seed));
  let srv = await start(dataDir);
  assert.deepEqual(await srv.words('BBBBBB'), seed);
  assert.deepEqual((await srv.words(await srv.group())).added, []);
  await srv.stop();
  // With none, the first group made gets them, and only the first.
  dataDir = temp();
  fs.writeFileSync(path.join(dataDir, 'dictionary.json'), JSON.stringify(seed));
  srv = await start(dataDir);
  assert.deepEqual(await srv.words(await srv.group()), seed);
  assert.deepEqual((await srv.words(await srv.group())).added, []);
  await srv.stop();
});
