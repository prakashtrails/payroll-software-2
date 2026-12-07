// Resume screening work queue — lets several job roles screen at the same
// time and keeps going while HR switches roles or opens another page.
//
// Work is grouped in lanes, one per job role. Free workers take the next
// task from the lane with the fewest tasks running (round-robin on ties), so
// a 50-resume upload for one role doesn't hold up a 5-resume upload for
// another. A task id already
// waiting or running in its lane is not queued twice; queueing it again
// swaps in the newer `run` (e.g. after the criteria change) if it hasn't
// started yet.
//
// Pure JS with no app imports, so it is unit-tested in node.

/**
 * task = { id, label?, run: async (update) => ({ state?, note?, ...result }) }
 *   update({ state, note }) shows progress on the task's row while it runs.
 *   The resolved value becomes the task's result; its `state` ('done' or
 *   'skipped') and `note` are shown. A throw marks the task 'error'.
 */
export function createScreeningQueue({ concurrency = 4, keepFinishedMs = 6000, now = () => Date.now() } = {}) {
  const lanes = new Map(); // key -> lane
  const order = []; // lane keys, round-robin order
  const listeners = new Set();
  const doneListeners = new Set();
  let active = 0;
  let cursor = 0;
  let version = 0;
  let snap = null;

  const changed = () => {
    version++;
    snap = null;
    listeners.forEach((fn) => fn());
  };

  function laneFor(key, label) {
    let lane = lanes.get(key);
    if (!lane) {
      lane = { key, label: label || key, pending: [], running: new Set(), items: new Map(), done: 0, failed: 0, total: 0, finishedAt: null };
      lanes.set(key, lane);
      order.push(key);
    }
    if (label) lane.label = label;
    return lane;
  }

  /** The role with work waiting and the fewest tasks running; ties go round-robin. */
  function pickNext() {
    let best = null;
    let bestAt = -1;
    for (let i = 0; i < order.length; i++) {
      const at = (cursor + i) % order.length;
      const lane = lanes.get(order[at]);
      if (lane?.pending.length && (!best || lane.running.size < best.running.size)) { best = lane; bestAt = at; }
    }
    if (best) cursor = (bestAt + 1) % order.length;
    return best;
  }

  function pump() {
    while (active < concurrency) {
      const lane = pickNext();
      if (!lane) break;
      const task = lane.pending.shift();
      lane.running.add(task.id);
      active++;
      const item = lane.items.get(task.id);
      Object.assign(item, { state: 'working' });
      const update = (patch) => {
        if (lane.items.get(task.id) !== item) return;
        Object.assign(item, patch, { state: patch?.state || 'working' });
        changed();
      };
      changed();
      Promise.resolve()
        .then(() => task.run(update))
        .then(
          (result) => finish(lane, task, item, result || {}, null),
          (err) => finish(lane, task, item, null, err),
        );
    }
  }

  function finish(lane, task, item, result, err) {
    active--;
    lane.running.delete(task.id);
    lane.done++;
    if (err) {
      lane.failed++;
      Object.assign(item, { state: 'error', note: String(err?.message || err).slice(0, 200) });
    } else {
      Object.assign(item, { state: result.state === 'skipped' ? 'skipped' : result.state === 'error' ? 'error' : 'done', note: result.note ?? item.note ?? '' });
      if (item.state === 'error') lane.failed++;
    }
    if (!lane.pending.length && !lane.running.size) lane.finishedAt = now();
    doneListeners.forEach((fn) => {
      try { fn({ key: lane.key, id: task.id, result, error: err }); } catch { /* a listener's bug must not stop the queue */ }
    });
    changed();
    pump();
  }

  /** Adds tasks to a lane. Returns how many were actually queued. */
  function enqueue(key, label, tasks) {
    const lane = laneFor(key, label);
    if (lane.finishedAt !== null) {
      // A finished lane starts counting afresh; its old rows go.
      Object.assign(lane, { done: 0, failed: 0, total: 0, finishedAt: null });
      lane.items = new Map();
    }
    let added = 0;
    for (const t of tasks || []) {
      if (!t?.id || typeof t.run !== 'function') continue;
      if (lane.running.has(t.id)) continue;
      const waiting = lane.pending.find((p) => p.id === t.id);
      if (waiting) { waiting.run = t.run; continue; }
      lane.pending.push({ id: t.id, run: t.run });
      lane.items.set(t.id, { id: t.id, label: t.label || t.id, state: 'waiting', note: '' });
      lane.total++;
      added++;
    }
    changed();
    pump();
    return added;
  }

  /** Drops a lane's waiting tasks (running ones finish). */
  function cancel(key) {
    const lane = lanes.get(key);
    if (!lane) return;
    for (const t of lane.pending) {
      lane.items.delete(t.id);
      lane.total--;
    }
    lane.pending = [];
    if (!lane.running.size) lane.finishedAt = now();
    changed();
  }

  /** Read-only view for the UI. Finished lanes stay visible for a few seconds. */
  function snapshot() {
    if (snap) return snap;
    const t = now();
    const out = [];
    for (const key of order) {
      const lane = lanes.get(key);
      if (!lane || !lane.total) continue;
      if (lane.finishedAt !== null && t - lane.finishedAt > keepFinishedMs) continue;
      out.push({
        key,
        label: lane.label,
        total: lane.total,
        done: lane.done,
        failed: lane.failed,
        waiting: lane.pending.length,
        running: lane.running.size,
        finished: lane.finishedAt !== null,
        items: [...lane.items.values()].map((i) => ({ ...i })),
      });
    }
    snap = { version, lanes: out, busy: active > 0 || out.some((l) => !l.finished) };
    return snap;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /** fn({ key, id, result, error }) after every task. */
  function onTaskDone(fn) {
    doneListeners.add(fn);
    return () => doneListeners.delete(fn);
  }

  /** Is this task waiting or running? */
  function has(key, id) {
    const lane = lanes.get(key);
    return !!lane && (lane.running.has(id) || lane.pending.some((p) => p.id === id));
  }

  /** Lets the UI re-check which finished lanes to hide. */
  function tick() { snap = null; listeners.forEach((fn) => fn()); }

  return { enqueue, cancel, snapshot, subscribe, onTaskDone, has, tick };
}

/** The app-wide queue: lives as long as the browser tab, across page changes. */
export const atsQueue = createScreeningQueue({ concurrency: 4 });
