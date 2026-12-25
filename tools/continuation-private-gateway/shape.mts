import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { gunzipSync, zstdDecompressSync } from "node:zlib";

const [root, shape, roundsText, outFile] = process.argv.slice(2);
const rounds = Number(roundsText);
if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`rounds must be 1 or more, not ${roundsText}`);
const interfaces = () => fs.readFileSync("/proc/self/net/dev", "utf8").split("\n").slice(2).map((l) => l.split(":")[0].trim()).filter(Boolean).join();
if (interfaces() !== "lo") {
  console.error(`refusing to start: this process can see a network other than loopback (${interfaces()}). Use run.sh.`);
  process.exit(64);
}
const VIA = process.env.QA_VIA ?? "direct";
const src = (p) => import(pathToFileURL(path.join(root, "extensions/qa-lab/src", p)).href);
const { closeQaHttpServer, dispatchQaHttpRequest, startQaBusServer } = await src("bus-server.ts");
const { createQaBusState } = await src("bus-state.ts");
const { createQaGatewayChild } = await src("gateway-child.ts");
const { createQaChannelTransport } = await src("qa-channel-transport.ts");
const { readBody } = await src("providers/mock-openai/mock-openai-contracts.ts");
const { MockResponseStream } = await src("providers/mock-openai/mock-openai-stream.ts");
const { writeMockOpenAiResponsesHttp } = await src("providers/mock-openai/mock-openai-responses-http.ts");
const { attachQaMockResponsesWebSocketServer } = await src("providers/mock-openai/mock-openai-responses-websocket.ts");
const { writeJson } = await src("providers/shared/http-json.ts");
const { createMockProviderMap, listMockCodexModelInfos } = await src("providers/shared/mock-model-config.ts");

const MODEL = "mock-openai/gpt-5.6-luna";
const UTILITY = "mock-openai/qa-utility";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codexBin = createRequire(path.join(root, "extensions/codex/package.json")).resolve("@openai/codex/bin/codex.js");
const trace = [];
const t0 = Date.now();
const note = (kind, data = {}) => trace.push({ ms: Date.now() - t0, kind, ...data });

let turn;
// What the scripted model does in each kind of turn. The last entry is how the turn ends.
const W = "work", D = "delegate", M = "post", F = "post-final", T = "text", E = "empty";
const SHAPES = {
  "work-text": { prompt: [W, M, T], wake: [M, T], want: { wake: 1, child: 0, ret: 0 } },
  "work-msg": { prompt: [W, F], wake: [F], want: { wake: 1, child: 0, ret: 0 } },
  "del-text": { prompt: [D, M, T], ret: [M, T], want: { wake: 0, child: 1, ret: 1 } },
  "del-msg": { prompt: [D, F], ret: [F], want: { wake: 0, child: 1, ret: 1 } },
  "wake-del-text": { prompt: [W, F], wake: [M, D, T], ret: [M, T], want: { wake: 1, child: 1, ret: 1 } },
  "wake-del-msg": { prompt: [W, F], wake: [D, F], ret: [F], want: { wake: 1, child: 1, ret: 1 } },
  "wake-del-empty": { prompt: [W, F], wake: [M, D, E], ret: [F], want: { wake: 1, child: 1, ret: 1 } },
  "prompt-del-empty": { prompt: [M, D, E], ret: [F], want: { wake: 0, child: 1, ret: 1 } },
  "wake-empty": { prompt: [W, F], wake: [M, E], want: { wake: 1, child: 0, ret: 0 } },
  "prompt-empty": { prompt: [M, E], want: { wake: 0, child: 0, ret: 0 } },
  "restart-work": { prompt: [W, F], wake: [F], delay: 20, restartAt: "replied", want: { wake: 1, child: 0, ret: 0 } },
  "restart-child": { prompt: [D, F], childMs: 25000, restartAt: "child", want: { wake: 0, child: 1, ret: 0, told: 1 } },
  "del-busy": { prompt: [D, F], ret: [F], childMs: 12000, busyAt: "child", want: { wake: 0, child: 1, ret: 1 } },
  "work-busy": { prompt: [W, F], wake: [F], delay: 15, busyAt: "replied", want: { wake: 1, child: 0, ret: 0 } },
  "dup-inbound": { prompt: [W, F], wake: [F], dup: true, want: { wake: 1, child: 0, ret: 0 } },
};
const S = SHAPES[shape];
if (!S) throw new Error(`unknown shape ${shape}`);
const NOTICE = "deliver a background task's result";
const noticesSeen = [];
let otherTurns = 0;
const childrenAnswering = new Set();
const count = {};
const acts = {};
const bump = (key, what) => { count[key] ??= { wake: 0, child: 0, ret: 0, prompt: 0 }; count[key][what] += 1; };
const textOf = (item) => typeof item?.content === "string" ? item.content : Array.isArray(item?.content) ? item.content.map((p) => p?.text ?? "").join("\n") : "";
const toolNames = (body) => (Array.isArray(body.tools) ? body.tools : []).flatMap((t) => t.type === "namespace" ? (t.tools ?? []).map((c) => `${t.name}/${c.name}`) : [t.name ?? t.type]);

const dispatch = async ({ body }) => {
  const model = typeof body.model === "string" ? body.model : "";
  const stream = new MockResponseStream(`resp_${randomUUID()}`);
  if (model === "qa-utility") {
    stream.message({ id: `msg_${randomUUID()}`, text: "Continuation check" });
    return { events: stream.complete(4), model };
  }
  const input = Array.isArray(body.input) ? body.input : [];
  const at = input.findLastIndex((i) => i?.role === "user");
  noticesSeen.push({ ms: Date.now(), n: JSON.stringify(input).split(NOTICE).length - 1 });
  const lastUser = at < 0 ? "" : textOf(input[at]);
  const mark = lastUser.lastIndexOf("Current user request:");
  const request = lastUser.slice(Math.max(0, mark));
  const step = input.slice(at + 1).filter((i) => String(i?.type).endsWith("_output")).length;
  const find = (re, s = request) => re.exec(s)?.[1];
  const ret = find(/CHILDDONE-([0-9a-f]{8})/), wake = request.includes("[continuation:wake]") ? find(/WAKE-([0-9a-f]{8})/) : undefined;
  // A parent turn can carry a note that names the child's task: only a turn with the subagent context is the child.
  const child = lastUser.includes("[Subagent Context]") ? find(/CHILDTASK-([0-9a-f]{8})/) : undefined, prompt = find(/PROMPT-([0-9a-f]{8})/);
  const hello = request.includes("@openclaw hello");
  const role = prompt ? "prompt" : ret ? "ret" : wake ? "wake" : hello ? "other" : child ? "child" : "unmatched";
  const key = prompt ?? ret ?? wake ?? (hello ? turn?.key : child);
  const names = toolNames(body);
  const id = () => randomUUID().replaceAll("-", "");
  const call = (name, args) => {
    const i = id();
    const entry = (Array.isArray(body.tools) ? body.tools : []).find((t) => t.type === "namespace" && t.tools?.some((c) => c.name === name));
    stream.tool({ type: "function_call", id: `fc_${i}`, call_id: `call_${i}`, name, ...(entry ? { namespace: entry.name } : {}), arguments: JSON.stringify(args) });
  };
  const post = (text, final) => {
    const args = { action: "send", message: text, final };
    if (VIA === "script") { const i = id(); stream.tool({ type: "custom_tool_call", id: `ctc_${i}`, call_id: `call_${i}`, name: "exec", input: `const sent = await tools.message(${JSON.stringify(args)});\ntext(JSON.stringify(sent));` }); }
    else call("message", args);
  };
  const word = { prompt: "DONE", wake: "WOKE", ret: "RETURNED", other: "HELLO" }[role];
  let act;
  if (role === "child") {
    act = "child answer";
    if (step === 0) bump(key, "child");
    if (S.childMs && count[key].child === 1) { childrenAnswering.add(key); await sleep(S.childMs); childrenAnswering.delete(key); }
    stream.message({ id: `msg_${randomUUID()}`, text: `CHILDDONE-${key}` });
  } else if (role === "unmatched") {
    act = "unmatched";
    stream.message({ id: `msg_${randomUUID()}`, text: "Nothing to do." });
  } else {
    if (step === 0 && role === "other") otherTurns += 1;
    else if (step === 0) bump(key, role);
    const plan = role === "other" ? [F] : S[role] ?? [T];
    act = plan[step] ?? "past the end";
    ((acts[key] ??= {})[role] ??= new Set()).add(step);
    if (act === W) call("continue_work", { reason: `WAKE-${key}`, delaySeconds: S.delay ?? 5 });
    else if (act === D) call("continue_delegate", { task: `Answer with one line. CHILDTASK-${key}`, delaySeconds: 0 });
    else if (act === M) post(`${word} ${key}`, false);
    else if (act === F) post(`${word} ${key}`, true);
    else if (act !== E) stream.message({ id: `msg_${randomUUID()}`, text: "Nothing more." });
  }
  if (role === "unmatched" || act === "past the end") fs.writeFileSync(outFile.replace(/json$/, `input-${trace.length}.txt`), JSON.stringify(input, null, 1));
  const last = input.at(-1);
  note("request", { role, key, step, act, thread: body.prompt_cache_key ?? body.conversation_id, items: input.length, nTools: names.length, ...(step === 0 ? { text: request.slice(-900), chars: lastUser.length, carriesReturn: lastUser.includes("CHILDDONE-") || undefined } : {}), lastType: last?.type, lastRole: last?.role, lastOutput: String(last?.type).endsWith("_output") ? JSON.stringify(last.output).slice(0, 300) : undefined, ...(trace.some((e) => e.tools) ? {} : { tools: names }) });
  return { events: stream.complete(16), model };
};

// Local trace receiver: reads the span fields we need out of the OTLP protobuf.
const spans = [];
const pb = (buf) => {
  const out = []; let p = 0;
  const varint = () => { let r = 0n, s = 0n; for (;;) { const b = buf[p++]; r |= BigInt(b & 127) << s; if (b < 128) return r; s += 7n; } };
  while (p < buf.length) {
    const tag = Number(varint()), f = tag >> 3, w = tag & 7;
    if (w === 0) out.push([f, varint()]);
    else if (w === 1) { out.push([f, buf.readBigUInt64LE(p)]); p += 8; }
    else if (w === 2) { const n = Number(varint()); out.push([f, buf.subarray(p, p + n)]); p += n; }
    else if (w === 5) { out.push([f, buf.readUInt32LE(p)]); p += 4; }
    else throw new Error(`wire type ${w}`);
  }
  return out;
};
const got = { posts: 0, errors: [] };
const otlp = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c)).on("end", () => {
    try {
      let raw = Buffer.concat(chunks);
      if (req.headers["content-encoding"] === "gzip") raw = gunzipSync(raw);
      if (req.url === "/v1/traces") {
        got.posts += 1;
        for (const [f, rs] of pb(raw)) if (f === 1) for (const [g, ss] of pb(rs)) if (g === 2) for (const [h, sp] of pb(ss)) if (h === 2) {
          const o = {};
          for (const [k, v] of pb(sp)) { if (k === 1) o.trace = v.toString("hex"); else if (k === 2) o.span = v.toString("hex"); else if (k === 4) o.parent = v.toString("hex"); else if (k === 5) o.name = v.toString(); else if (k === 7) o.start = Number(v / 1000000n); else if (k === 8) o.end = Number(v / 1000000n); else if (k === 15) o.status = Number(pb(v).find(([x]) => x === 3)?.[1] ?? 0n); }
          spans.push(o);
        }
      }
    } catch (error) { got.errors.push(String(error)); }
    res.writeHead(200, { "content-type": "application/x-protobuf" }).end();
  });
});
otlp.listen(0, "127.0.0.1");
await once(otlp, "listening");

const server = createServer((req, res) => dispatchQaHttpRequest(res, async () => {
  if (req.method === "GET" && req.url?.startsWith("/v1/models")) writeJson(res, 200, { data: [{ id: "gpt-5.6-luna", object: "model" }], models: listMockCodexModelInfos() });
  else if (req.method === "POST" && req.url === "/v1/responses") await writeMockOpenAiResponsesHttp(res, true, await dispatch({ body: JSON.parse(await readBody(req)) }));
  else res.writeHead(404).end();
}));
const sockets = attachQaMockResponsesWebSocketServer({ server, dispatch });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const providerBaseUrl = `http://127.0.0.1:${server.address().port}/v1`;
const state = createQaBusState();
const transport = createQaChannelTransport(state);
const bus = await startQaBusServer({ state });
const owner = createQaGatewayChild();
const results = [];
let gateway;
try {
  gateway = await owner.start({
    repoRoot: root,
    providerBaseUrl,
    providerMode: "mock-openai",
    primaryModel: MODEL,
    alternateModel: "mock-openai/gpt-5.6-luna-alt",
    forcedRuntime: "codex",
    transport,
    transportBaseUrl: bus.baseUrl,
    controlUiEnabled: false,
    enabledPluginIds: ["codex", "diagnostics-otel"],
    prepareState: async ({ tempRoot }) => {
      const file = path.join(tempRoot, "codex-model-catalog.json");
      const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const m of catalog.models) m.tool_mode = "code_mode";
      fs.writeFileSync(file, JSON.stringify(catalog));
    },
    mutateConfig: (cfg) => {
      const utility = createMockProviderMap("mock-openai", providerBaseUrl, [UTILITY])["mock-openai"];
      cfg.models ??= {};
      cfg.models.providers = { ...cfg.models.providers, ...(utility && !cfg.models.providers?.["mock-openai"] ? { "mock-openai": utility } : {}) };
      cfg.agents ??= {};
      cfg.agents.defaults ??= {};
      cfg.agents.defaults.continuation = { enabled: true, minDelayMs: 5000, defaultDelayMs: 5000 };
      cfg.messages = { ...cfg.messages, groupChat: { ...cfg.messages?.groupChat, visibleReplies: "message_tool" } };
      cfg.tools = { ...cfg.tools, profile: "full", alsoAllow: ["continue_work", "continue_delegate", "message"] };
      note("config", { toolConfig: cfg.tools, agents: cfg.agents.list?.map((a) => ({ id: a.id, tools: a.tools })), entries: cfg.agents.entries && Object.keys(cfg.agents.entries) });
      cfg.plugins ??= {};
      cfg.plugins.slots = { ...cfg.plugins.slots, memory: "none" };
      cfg.plugins.entries = { ...cfg.plugins.entries, "skill-workshop": { enabled: false }, codex: { ...cfg.plugins.entries?.codex, enabled: true, config: { ...cfg.plugins.entries?.codex?.config, appServer: { ...cfg.plugins.entries?.codex?.config?.appServer, command: codexBin } } } };
      cfg.plugins.entries["diagnostics-otel"] = { ...cfg.plugins.entries["diagnostics-otel"], enabled: true };
      cfg.diagnostics = { ...cfg.diagnostics, enabled: true, otel: { enabled: true, endpoint: `http://127.0.0.1:${otlp.address().port}`, protocol: "http/protobuf", serviceName: "private-qa", traces: true, metrics: false, logs: false, sampleRate: 1, flushIntervalMs: 1000 } };
      return cfg;
    },
  });
  await transport.waitReady({ gateway });
  const ownNet = fs.readlinkSync("/proc/self/ns/net");
  const contained = (when) => {
    const lo = interfaces();
    const mine = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
    const gone = (p) => { try { return /^\S+ \(.*\) [ZX] /s.test(fs.readFileSync(`/proc/${p}/stat`, "utf8")); } catch (error) { return error.code === "ENOENT" || error.code === "ESRCH"; } };
    const bad = mine.filter((p) => { try { return fs.readlinkSync(`/proc/${p}/ns/net`) !== ownNet; } catch { return !gone(p); } });
    note("contained", { when, interfaces: lo, netns: ownNet, processes: mine.length, outside: bad.length });
    if (lo !== "lo" || bad.length) throw new Error("a process of this run can see a network other than loopback, or couldn't be checked");
  };
  contained("ready");
  const conversation = { id: "continuation-room", kind: "channel" };
  const posts = (key, w) => state.getSnapshot().messages.filter((m) => m.direction === "outbound" && m.text === `${w} ${key}`).length;
  const restart = async (why, whileStopped = () => {}) => { note("restart", { why }); await gateway.restartAfterStateMutation(async ({ stateDir }) => whileStopped(stateDir)); await transport.waitReady({ gateway }); contained(`after restart: ${why}`); note("restarted", { why }); };
  if (process.env.QA_PARENT_REVISION) {
    await transport.sendInbound({ accountId: "default", conversation, senderId: "tester", senderName: "Tester", text: "@openclaw hello" });
    await sleep(15_000);
    const listed = await gateway.call("sessions.list", {});
    const key = listed.sessions.map((s) => s.key).find((k) => k.includes(conversation.id));
    await gateway.call("sessions.reset", { key });
    note("parent session reset, so it has a revision", { key });
    await sleep(5_000);
  }
  for (let r = 0; r < rounds; r++) {
    if (process.env.QA_PRE && r === Number(process.env.QA_PRE_ROUND ?? 0)) {
      const seen = trace.length;
      for (const text of JSON.parse(process.env.QA_PRE)) {
        note("inbound before", { text });
        await transport.sendInbound({ accountId: "default", conversation, senderId: "tester", senderName: "Tester", text });
        await sleep(12_000);
      }
      note("requests from it", { n: trace.slice(seen).filter((e) => e.kind === "request").length });
    }
    if (process.env.QA_LONGID && r === 1) {
      note("restart", { why: "one stored call id made long" });
      await gateway.restartAfterStateMutation(async ({ stateDir }) => {
        const db = new DatabaseSync(path.join(stateDir, "agents/qa/agent/openclaw-agent.sqlite"));
        const raw = (e) => e.event_json ?? zstdDecompressSync(e.event_zstd).toString("utf8");
        const all = db.prepare("select session_id, seq, event_json, event_zstd from transcript_events order by session_id, seq").all();
        let old;
        for (const e of all) { const m = JSON.parse(raw(e)).message; if (m?.role === "toolResult" && typeof m.toolCallId === "string") { old = m.toolCallId; break; } }
        const long = `${old}|${"x".repeat(Number(process.env.QA_LONGID))}`;
        let n = 0;
        for (const e of all) { const t = raw(e); if (!old || !t.includes(old)) continue; const next = t.replaceAll(old, long); n += 1; db.prepare("update transcript_events set event_json = ?, event_zstd = null, event_utf8_bytes = ? where session_id = ? and seq = ?").run(next, Buffer.byteLength(next), e.session_id, e.seq); }
        const other = {};
        for (const { name } of db.prepare("select name from sqlite_master where type = 'table' and name <> 'transcript_events'").all()) {
          for (const { name: col } of db.prepare(`pragma table_info("${name}")`).all()) { try { const c = db.prepare(`select count(*) n from "${name}" where instr(cast("${col}" as text), ?) > 0`).get(old).n; if (c) other[`${name}.${col}`] = c; } catch {} }
        }
        db.close();
        note("long id injected", { oldLength: old?.length, newLength: long.length, rows: n, alsoIn: other });
      });
      await transport.waitReady({ gateway });
      contained("after the injection");
    }
    const key = randomUUID().slice(0, 8);
    turn = { key };
    count[key] = { wake: 0, child: 0, ret: 0, prompt: 0 };
    const row = { key, round: r + 1, turn: r === 0 ? "first after start" : "later", startedAt: Date.now() };
    results.push(row);
    const inbound = { accountId: "default", conversation, senderId: "tester", senderName: "Tester", text: `@openclaw PROMPT-${key}` };
    if (S.dup) { const id = randomUUID(); state.addInboundMessage(inbound, id); await sleep(300); state.addInboundMessage(inbound, id); }
    else await transport.sendInbound(inbound);
    const until = async (ms, ok) => { const end = Date.now() + ms; while (Date.now() < end && !ok()) await sleep(100); return ok(); };
    row.replied = await until(120_000, () => posts(key, "DONE") > 0);
    row.repliedMs = Date.now() - row.startedAt;
    // Judged while the Gateway is stopped: the restart only counts if the work was really still waiting.
    if (S.restartAt === "replied") {
      await sleep(2_000);
      await restart("before the wake is due", (stateDir) => {
        const db = new DatabaseSync(path.join(stateDir, "state/openclaw.sqlite"), { readOnly: true });
        const waiting = db.prepare("select count(*) n from continuation_records where kind = 'work' and status in ('queued', 'running') and ended_at is null and created_at >= ?").get(row.startedAt).n;
        db.close();
        row.interrupted = waiting === 1 && count[key].wake === 0;
        note("stopped", { key, waitingWakes: waiting, wakesRun: count[key].wake });
      });
    }
    if (S.restartAt === "child") {
      row.childSeen = await until(40_000, () => count[key].child > 0);
      await sleep(1_000);
      await restart("while the child is working", () => {
        row.interrupted = row.childSeen && childrenAnswering.has(key);
        note("stopped", { key, childAnswering: childrenAnswering.has(key), allAnswering: childrenAnswering.size });
      });
    }
    if (S.busyAt) {
      if (S.busyAt === "child") row.childSeen = await until(40_000, () => count[key].child > 0);
      const before = otherTurns;
      await transport.sendInbound({ accountId: "default", conversation, senderId: "tester", senderName: "Tester", text: "@openclaw hello" });
      row.busy = (await until(20_000, () => otherTurns > before && posts(key, "HELLO") > 0)) && count[key].wake === 0 && count[key].ret === 0;
      note("another message", { key, turnRanWhileWaiting: row.busy });
    }
    const w = S.want;
    row.settled = await until(Number(process.env.QA_WAIT ?? 75_000), () => count[key].wake >= w.wake && count[key].child >= w.child && count[key].ret >= w.ret && (!w.wake || posts(key, "WOKE") > 0) && (!w.ret || posts(key, "RETURNED") > 0));
    row.settledMs = Date.now() - row.startedAt;
    await sleep(8_000);
    contained(`round ${r + 1}`);
    row.endedAt = Date.now();
  }
  if (S.want.told) {
    const from = Date.now();
    await transport.sendInbound({ accountId: "default", conversation, senderId: "tester", senderName: "Tester", text: "@openclaw hello" });
    await sleep(20_000);
    const last = noticesSeen.filter((x) => x.ms >= from);
    note("notices in the parent's next turn", { seen: last.map((x) => x.n), rounds });
    for (const row of results) row.told = last.length > 0 && last[0].n === rounds;
  }
  await sleep(35_000);
  const tally = (row) => ({ ...count[row.key], DONE: posts(row.key, "DONE"), WOKE: posts(row.key, "WOKE"), RETURNED: posts(row.key, "RETURNED") });
  for (const row of results) row.before = tally(row);
  await restart("after everything, to see if anything comes twice");
  await sleep(45_000);
  for (const row of results) row.after = tally(row);
  for (const row of results) row.outbound = state.getSnapshot().messages.filter((m) => m.direction === "outbound" && m.timestamp >= row.startedAt && m.timestamp < row.endedAt).map((m) => m.text.slice(0, 160));
} catch (error) {
  note("error", { error: String(error?.stack ?? error).slice(0, 4000) });
} finally {
  const logs = gateway?.logs() ?? "";
  let rows = [], records = [], users = [], runs = [], sessions = [];
  const dbs = [];
  try {
    for (const f of ["state/state/openclaw.sqlite", "state/openclaw.sqlite", "state/agents/qa/agent/openclaw-agent.sqlite"]) if (gateway && fs.existsSync(path.join(gateway.tempRoot, f))) dbs.push(f);
    for (const f of dbs) {
      const db = new DatabaseSync(path.join(gateway.tempRoot, f), { readOnly: true });
      const has = (t) => db.prepare("select 1 from sqlite_master where name = ?").get(t);
      if (has("continuation_records")) records.push(...db.prepare("select kind, status, phase, failure_reason, created_at, ended_at from continuation_records order by created_at").all());
      if (has("transcript_events")) {
        for (const e of db.prepare("select * from transcript_events").all()) {
          let m; try { m = JSON.parse(e.event_json ?? zstdDecompressSync(e.event_zstd).toString("utf8")); } catch { continue; }
          const msg = m.message ?? m;
          if (msg?.role !== "user") continue;
          const c = msg.content; const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((p) => p?.type === "text").map((p) => p.text ?? "").join("") : "";
          users.push({ shape: typeof c === "string" ? "string" : Array.isArray(c) ? c.map((p) => p?.type).join(",") : typeof c, chars: text.length, blank: !text.trim(), keys: Object.keys(msg).join(","), head: text.slice(0, 60) });
        }
      }
      if (has("session_nodes")) sessions.push(...db.prepare("select session_key, json_extract(entry_json, '$.lifecycleRevision') is not null hasRevision, json_extract(entry_json, '$.continuationChainId') is not null hasChain from session_nodes").all());
      if (has("subagent_runs")) runs.push(...db.prepare("select created_at, json_extract(payload_json, '$.delivery.status') delivery, json_extract(payload_json, '$.completionRequesterSessionId') is not null hasSession, json_extract(payload_json, '$.completionRequesterLifecycleRevision') is not null hasRevision, json_extract(payload_json, '$.completionRequesterContinuationChainId') is not null hasChain, json_extract(payload_json, '$.execution.outcome.status') outcome from subagent_runs order by created_at").all());
      if (has("delivery_queue_entries")) rows.push(...db.prepare("select queue_name, status, count(*) n from delivery_queue_entries group by 1,2").all());
      db.close();
    }
  } catch (error) { rows.push({ error: String(error).slice(0, 200) }); }
  const stopped = await owner.stop();
  for (const s of [sockets]) await s?.close?.();
  await closeQaHttpServer(server).catch(() => {});
  await bus.stop();
  await new Promise((r) => otlp.close(r));
  const w = S.want;
  const cleaned = stopped.process === "confirmed-stopped" && stopped.errors.length === 0;
  for (const row of results) {
    row.records = records.filter((x) => x.created_at >= row.startedAt && x.created_at < (row.endedAt ?? Infinity));
    const mine = spans.filter((s) => s.start >= row.startedAt && s.start < (row.endedAt ?? Infinity));
    row.spans = mine.length; row.traces = new Set(mine.map((s) => s.trace)).size;
    row.continuationSpans = Object.fromEntries([...new Set(mine.map((s) => s.name).filter((n) => /continuation|delegate/.test(n)))].map((n) => [n, mine.filter((s) => s.name === n).length]));
    const ok = (t) => t && t.DONE === 1 && t.wake === w.wake && t.WOKE === w.wake && t.child === w.child && t.ret === w.ret && t.RETURNED === w.ret;
    row.delivered = Boolean(ok(row.before)); row.noReplay = JSON.stringify(row.before) === JSON.stringify(row.after);
    const kinds = (kind) => row.records.filter((x) => x.kind === kind).length;
    row.recordsClean = row.records.length === w.wake + w.child && kinds("work") === w.wake && kinds("delegate") === w.child && row.records.every((x) => x.status === "succeeded" && x.ended_at);
    row.missed = [["prompt", 1], ["wake", w.wake], ["ret", w.ret]].flatMap(([role, wanted]) => wanted && (role === "prompt" || row.after[role] > 0) ? (S[role] ?? []).flatMap((act, step) => acts[row.key]?.[role]?.has(step) ? [] : [`${role} step ${step + 1} (${act})`]) : []);
    if (S.busyAt && !row.busy) row.missed.push("another turn while the work was waiting");
    if (S.restartAt && !row.interrupted) row.missed.push("a restart while the work was waiting");
    row.pass = row.missed.length === 0 && (!w.told || row.told === true) && row.delivered && Boolean(ok(row.after)) && row.recordsClean && row.spans > 0;
  }
  const parents = sessions.filter((x) => x.session_key.includes("continuation-room") && !x.session_key.includes(":subagent:"));
  const complete = results.length === rounds && results.every((r) => r.after);
  const pass = complete && cleaned && results.every((r) => r.pass);
  const log = logs.split("\n").filter((l) => /incomplete turn|finalization|queued continue_|work-drive-skipped|catalog changed|replay-unsafe|OTLP|delegate-rejected|interrupted/i.test(l)).map((l) => l.slice(0, 420));
  fs.writeFileSync(outFile, JSON.stringify({ root, shape, via: VIA, rounds, want: w, complete, cleaned, pass, results, records, rows, users, runs, sessions, parentHasRevision: parents.map((x) => Boolean(x.hasRevision)), log, otlp: { ...got, spans: spans.length }, stopped: stopped.process, stopErrors: stopped.errors.map(String), trace }, null, 1));
  fs.writeFileSync(outFile.replace(/json$/, "spans.json"), JSON.stringify(spans));
  fs.writeFileSync(outFile.replace(/json$/, "gateway.txt"), logs);
  console.log(JSON.stringify({ shape, via: VIA, complete, cleaned, pass, results: results.map(({ key, startedAt, endedAt, ...r }) => r), log: log.length, otlp: got, stopErrors: stopped.errors.length, error: trace.find((e) => e.kind === "error")?.error?.slice(0, 600) }));
  process.exit(pass ? 0 : 1);
}
