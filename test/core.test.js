import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rollBoard, isPath, solve, wordOn } from '../public/core/board.js';
import { WordList, Dictionary } from '../public/core/words.js';
import { points, scoreRound } from '../public/core/scoring.js';
import { Room } from '../public/core/room.js';

const load = (f) => fs.readFileSync(new URL('../public/words/' + f, import.meta.url), 'utf8');
const text = load('full.txt');
const full = new WordList(text);
const common = new WordList(load('common.txt'));

test('word list search agrees with a set', () => {
  const all = text.trim().split('\n');
  const set = new Set(all);
  for (let i = 0; i < all.length; i += 97) assert.equal(full.find(all[i]), 2, all[i]);
  for (const w of [all[0], all.at(-1)]) assert.ok(full.has(w));
  for (const w of ['zzzz', 'aaa', 'qzx', 'catz']) assert.equal(full.has(w), set.has(w), w);
  assert.equal(full.find('quizz'), 1);
  assert.equal(full.find('zzzzzz'), 0);
});

test('boards have the right tiles and only one q, as qu', () => {
  for (const size of [4, 5]) for (let i = 0; i < 200; i++) {
    const b = rollBoard(size);
    assert.equal(b.length, size * size);
    assert.ok(b.every((t) => t === 'qu' || /^[a-pr-z]$/.test(t)));
  }
});

test('paths must touch and not reuse a tile', () => {
  const b = 'catsxxxxxxxxxxxx'.split('');
  assert.ok(isPath(b, [0, 1, 2]));
  assert.ok(!isPath(b, [0, 2]));
  assert.ok(!isPath(b, [0, 1, 0]));
  assert.ok(!isPath(b, [3, 4])); // no wrapping round the edge
  for (const bad of [null, [], ['0'], [-1], [16], [0.5]]) assert.ok(!isPath(b, bad));
});

test('solver finds exactly the words that a brute-force check finds', () => {
  const b = ['qu', 'i', 't', 'e', 's', 'a', 'r', 'n', 'l', 'o', 'd', 'g', 'm', 'e', 'p', 'h'];
  const found = solve(b, full);
  for (const [w, p] of found) { assert.ok(isPath(b, p)); assert.equal(wordOn(b, p), w); }
  const can = (w, at, used) => !w || b.some((t, i) => !used.includes(i) && w.startsWith(t) && isPath(b, at == null ? [i] : [at, i]) && can(w.slice(t.length), i, [...used, i]));
  const brute = text.trim().split('\n').filter((w) => can(w, null, []));
  assert.deepEqual([...found.keys()].sort(), brute.sort());
  assert.ok(found.has('quit'));
});

test('scoring', () => {
  assert.deepEqual(['at', 'cat', 'cats', 'coats', 'coated', 'coating', 'coasting', 'abcdefghij'].map(points), [0, 1, 1, 2, 3, 5, 11, 11]);
  const d = new Dictionary(full, { added: [], removed: [] });
  const e = { a: ['cat', 'coats', 'zoomer'], b: ['cat'] };
  assert.equal(scoreRound(e, d, { cancelShared: true }).a.total, 2);
  assert.equal(scoreRound(e, d, { cancelShared: false }).b.total, 1);
  assert.equal(d.set('zoomer', true, 'A person born around 2000', 'Ann'), true); d.set('coats', false);
  assert.equal(scoreRound(e, d, { cancelShared: true }).a.total, 3);
  d.set('zoomer', false); assert.equal(d.set('coats', true), true, 'putting a word back needs no definition');
  assert.deepEqual(d.changes, { added: [], removed: [], definitions: {} });
  d.set('zoomer', true, 'First meaning', 'Ann'); d.set('zoomer', true, 'Second meaning', 'Ben');
  assert.equal(d.changes.definitions.zoomer.text, 'Second meaning');
});

test('a full round, with a dictionary change that re-scores it', () => {
  let clock = 1000;
  const room = new Room({ full, common, now: () => clock });
  const a = room.join({ token: 'aaaaaaaa', name: 'Ann' }).id;
  const b = room.join({ token: 'bbbbbbbb', name: 'Ben' }).id;
  room.connect(a); room.connect(b);
  assert.equal(room.join({ token: 'cccccccc', name: 'ann' }).error, 'name-taken');
  room.handle(a, { t: 'start' });
  assert.equal(room.view(a).round.board, undefined, 'the board stays hidden in the countdown');
  clock = room.deadline; room.tick();
  room.state.round.board = ['c', 'a', 't', 's', 'z', 'o', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x', 'x'];
  const say = (id, path) => room.handle(id, { t: 'word', n: 1, round: 1, path }).reply.why;
  assert.equal(say(a, [0, 1, 2]), 'ok');
  assert.equal(say(a, [0, 1, 2]), 'again');
  assert.equal(say(b, [0, 1, 2]), 'ok');
  assert.equal(say(a, [0, 1, 2, 3]), 'ok');
  assert.equal(say(b, [4, 5, 0]), 'no');
  assert.equal(say(b, [0, 1]), 'short');
  assert.ok(!JSON.stringify(room.view(b)).includes('cats'), 'other words stay secret while playing');
  assert.ok(!JSON.stringify(room.view(b)).includes('aaaaaaaa'), 'tokens are never sent');
  room.handle(b, { t: 'dict', word: 'zoc', allowed: true, definition: 'A small zoo' });
  assert.deepEqual(room.dictionary.changes.added, [], 'no dictionary changes while playing');
  clock = room.deadline; room.tick();
  assert.equal(say(a, [0, 1, 2]), 'closed');
  let v = room.view(a);
  assert.equal(v.round.scores[a].total, 1);
  assert.equal(v.round.scores[b].total, 0);
  assert.equal(v.players[0].wins, 1);
  for (const definition of [undefined, '', '  ', '?!', 'zoc', ' Zoc. ', {}, 7]) {
    assert.equal(room.handle(b, { t: 'dict', word: 'zoc', allowed: true, definition }).reply.t, 'undefined-word');
  }
  assert.equal(room.view(a).round.scores[b].total, 0, 'no definition, no word');
  room.handle(b, { t: 'dict', word: 'zoc', allowed: true, definition: ' A small   zoo ' });
  v = room.view(a);
  const { at, ...zoc } = v.changes.definitions.zoc;
  assert.deepEqual(zoc, { text: 'A small zoo', by: 'Ben' });
  assert.equal(v.round.scores[b].total, 1);
  assert.deepEqual(v.players.map((p) => p.wins), [1, 1]);
  room.handle(a, { t: 'start' });
  assert.deepEqual(room.view(a).players.map((p) => p.points), [1, 1]);
});

test('starting a round is quick', () => {
  const room = new Room({ full, common });
  room.state.settings.size = 5;
  const t = performance.now();
  for (let i = 0; i < 10; i++) { room.start(); room.finish(); }
  const ms = (performance.now() - t) / 10;
  console.log('ms per 5x5 round', ms.toFixed(1), 'common words', room.state.round.missed.length);
  assert.ok(ms < 1000);
});
