// Run one k6 event-loop scenario (k6/websockets + k6/timers) in Node against a
// scripted gateway, in virtual time.
//
// k6-node-runtime.mjs drives k6/ws, whose connect() blocks one socket at a
// time. A scenario that holds two sockets at once (R-CW-IDLE-WAKE's observer
// and elector) uses the event-loop API instead, and this runtime is its
// counterpart: the scenario module, its manifest loading, libraries and
// evidence are the real code; only the k6 runtime is replaced. One virtual
// clock serves every socket and timer, and Date.now() reads it, so the
// scenario's own timestamps fall where the script puts them.
//
// gateway(frame, ctx) answers each frame a socket sends. ctx = {
//   socket,                       the sending socket's id ("s1", "s2", ...)
//   now(),                        virtual Date.now()
//   emit(afterMs, message, to),   deliver a frame to socket `to` later
//   closed(id),                   whether socket `id` is closed
// } and it returns the frames to deliver to the sender now.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const SHIM_URL = new URL('./k6-module-shim.mjs', import.meta.url).href;
let hooksRegistered = false;
let runs = 0;

function registerK6Modules() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'k6' || specifier.startsWith('k6/')) return { url: SHIM_URL, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
}

function k6LogLine(level, args) {
  const message = args.map((value) => (typeof value === 'string' ? value : String(value))).join(' ');
  return `time="${new Date().toISOString()}" level=${level} msg=${JSON.stringify(message)} source=console`;
}

/**
 * @returns {Promise<{log: string, frames: {socket: string, frame: object, at: number}[], checks: object[], closes: {socket: string, at: number}[]}>}
 */
export async function runK6EventLoopScenario({ scenarioPath, env, gateway, startMs = 1_797_958_800_000, maxVirtualMs = 900_000 }) {
  registerK6Modules();
  const frames = [];
  const checks = [];
  const closes = [];
  const lines = [];
  const queue = [];
  const cancelled = new Set();
  const sockets = new Map();
  let sequence = 0;
  let now = 0;
  let socketCount = 0;
  const clock = () => startMs + now;
  const schedule = (delayMs, fn) => {
    const id = ++sequence;
    queue.push({ at: now + Math.max(0, Number(delayMs) || 0), id, fn });
    return id;
  };
  const deliver = (to, message) => {
    const entry = sockets.get(to);
    if (!entry || entry.closed) return;
    entry.ws.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) });
  };
  const ctxFor = (socket) => ({
    socket,
    now: clock,
    emit: (afterMs, message, to = socket) => schedule(afterMs, () => deliver(to, message)),
    closed: (id) => sockets.get(id)?.closed !== false,
  });

  globalThis.__ENV = { ...env };
  globalThis.__VU = 1;
  globalThis.__ITER = 0;
  globalThis.open = (file) => readFileSync(file, 'utf8');
  globalThis.__k6NodeRuntime = {
    record(kind, name, value) {
      if (kind === 'check') checks.push({ name, passed: value });
    },
    setTimeout: (fn, delayMs) => schedule(delayMs, fn),
    clearTimeout: (id) => { cancelled.add(id); },
    openWebSocket(url, ws) {
      const id = `s${++socketCount}`;
      const entry = { ws, url, closed: false };
      sockets.set(id, entry);
      ws.send = (raw) => {
        if (entry.closed) throw new Error(`send on closed socket ${id}`);
        const frame = JSON.parse(raw);
        frames.push({ socket: id, frame, at: clock() });
        for (const reply of gateway(frame, ctxFor(id)) || []) schedule(0, () => deliver(id, reply));
      };
      ws.close = () => {
        if (entry.closed) return;
        entry.closed = true;
        schedule(0, () => {
          closes.push({ socket: id, at: clock() });
          ws.onclose?.({ code: 1000 });
        });
      };
      schedule(0, () => ws.onopen?.());
    },
  };

  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, now: Date.now };
  console.log = (...args) => lines.push(k6LogLine('info', args));
  console.info = console.log;
  console.warn = (...args) => lines.push(k6LogLine('warning', args));
  console.error = (...args) => lines.push(k6LogLine('error', args));
  Date.now = clock;
  try {
    runs += 1;
    const scenario = await import(`${pathToFileURL(scenarioPath).href}?k6-event-loop-run=${runs}`);
    scenario.default();
    while (queue.length) {
      queue.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = queue.shift();
      if (cancelled.has(next.id)) continue;
      if (next.at > maxVirtualMs) throw new Error(`scenario still running after ${maxVirtualMs} virtual ms`);
      now = next.at;
      next.fn();
    }
  } finally {
    Object.assign(console, { log: original.log, info: original.info, warn: original.warn, error: original.error });
    Date.now = original.now;
    delete globalThis.__k6NodeRuntime;
  }
  return { log: `${lines.join('\n')}\n`, frames, checks, closes };
}
