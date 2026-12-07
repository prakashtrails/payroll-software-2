import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScreeningQueue } from '../../src/lib/ats/screeningQueue.js';

// Resume screening background queue: several roles screen at the same time.

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(q) {
  for (let i = 0; i < 200 && q.snapshot().lanes.some((l) => !l.finished); i++) await tick();
}

/** A task that waits until released, recording the order tasks start in. */
function gated(started, id) {
  let release;
  const gate = new Promise((r) => { release = r; });
  return { id, label: id, release: () => release(), run: async () => { started.push(id); await gate; return { state: 'done', note: id }; } };
}

test('free workers take turns between roles, so a big upload does not hold up a small one', async () => {
  const q = createScreeningQueue({ concurrency: 2 });
  const started = [];
  const big = Array.from({ length: 6 }, (_, i) => gated(started, `A${i}`));
  const small = [gated(started, 'B0'), gated(started, 'B1')];
  q.enqueue('roleA', 'Accountant', big);
  q.enqueue('roleB', 'Sales', small);
  await tick();
  assert.deepEqual(started, ['A0', 'A1'], 'role A filled both workers first');
  big[0].release();
  await tick(); await tick();
  assert.equal(started[2], 'B0', 'the next free worker goes to role B, not A2');
  big[1].release();
  await tick(); await tick();
  assert.equal(started[3], 'A2');
  [...big, ...small].forEach((t) => t.release());
  await settle(q);
  const lanes = q.snapshot().lanes;
  assert.deepEqual(lanes.map((l) => [l.label, l.done, l.total]), [['Accountant', 6, 6], ['Sales', 2, 2]]);
});

test('a task already waiting or running is not queued twice; a waiting one takes the newer run', async () => {
  const q = createScreeningQueue({ concurrency: 1 });
  const started = [];
  const first = gated(started, 'x');
  q.enqueue('r', 'Role', [first, { id: 'y', run: async () => ({ note: 'old' }) }]);
  await tick();
  assert.equal(q.has('r', 'x'), true);
  assert.equal(q.enqueue('r', 'Role', [{ id: 'x', run: async () => ({}) }, { id: 'y', run: async () => ({ note: 'new' }) }]), 0);
  first.release();
  await settle(q);
  const items = q.snapshot().lanes[0].items;
  assert.equal(items.find((i) => i.id === 'y').note, 'new');
  assert.equal(q.snapshot().lanes[0].total, 2);
});

test('failures and skips are counted per role and do not stop the others', async () => {
  const q = createScreeningQueue({ concurrency: 3 });
  const done = [];
  q.onTaskDone(({ key, id, error }) => done.push(`${key}:${id}:${error ? 'err' : 'ok'}`));
  q.enqueue('a', 'A', [
    { id: '1', run: async () => { throw new Error('Larger than 5 MB'); } },
    { id: '2', run: async () => ({ state: 'skipped', note: 'already a candidate' }) },
    { id: '3', run: async (update) => { update({ note: 'Reading…' }); return { state: 'done' }; } },
  ]);
  q.enqueue('b', 'B', [{ id: '1', run: async () => ({}) }]);
  await settle(q);
  const [a, b] = q.snapshot().lanes;
  assert.equal(a.failed, 1);
  assert.deepEqual(a.items.map((i) => i.state), ['error', 'skipped', 'done']);
  assert.equal(a.items[0].note, 'Larger than 5 MB');
  assert.equal(b.done, 1);
  assert.equal(done.length, 4);
});

test('finished roles leave the panel after a while; a new upload to one starts its count afresh', async () => {
  let t = 1000;
  const q = createScreeningQueue({ concurrency: 2, keepFinishedMs: 5000, now: () => t });
  q.enqueue('a', 'A', [{ id: '1', run: async () => ({}) }]);
  await settle(q);
  assert.equal(q.snapshot().lanes[0].finished, true);
  t += 6000;
  q.tick();
  assert.equal(q.snapshot().lanes.length, 0);
  q.enqueue('a', 'A', [{ id: '2', run: async () => ({}) }, { id: '3', run: async () => ({}) }]);
  assert.equal(q.snapshot().lanes[0].total, 2);
  await settle(q);
  assert.equal(q.snapshot().lanes[0].done, 2);
});

test('cancel drops only what has not started', async () => {
  const q = createScreeningQueue({ concurrency: 1 });
  const started = [];
  const a = gated(started, 'a');
  q.enqueue('r', 'R', [a, gated(started, 'b'), gated(started, 'c')]);
  await tick();
  q.cancel('r');
  a.release();
  await settle(q);
  assert.deepEqual(started, ['a']);
  assert.equal(q.snapshot().lanes[0].total, 1);
});
