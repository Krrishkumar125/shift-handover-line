import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { HandoverStore } from "../src/store.mjs";
import { createApp } from "../src/server.mjs";

const root = new URL("../", import.meta.url);

async function startServer(store = new HandoverStore()) {
  const server = createApp(store);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { store, server, port: server.address().port, base: "http://127.0.0.1:" + server.address().port };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(saved)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });
}

test("render.yaml uses the free plan, runs the tests on build and checks /health", () => {
  const y = readFileSync(new URL("render.yaml", root), "utf8");
  assert.match(y, /type: web/);
  assert.match(y, /plan: free\b/);
  assert.match(y, /buildCommand: npm test/);
  assert.match(y, /startCommand: npm start/);
  assert.match(y, /healthCheckPath: \/health/);
  assert.match(y, /key: NODE_VERSION\n\s+value: "22"/);
  for (const secret of ["PUBLIC_HOST", "TWILIO_AUTH_TOKEN"]) {
    assert.match(y, new RegExp("key: " + secret + "\\n\\s+sync: false"), secret + " must be set in the host, not in the file");
  }
  assert.ok(!/disk/i.test(y), "no paid disk");
  assert.ok(!/AC[0-9a-f]{32}/.test(y), "no Twilio account sid in the file");
});

test("package.json declares Node 22 or newer, a start script and the MIT license", () => {
  const p = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
  assert.equal(p.engines.node, ">=22");
  assert.equal(p.scripts.start, "node src/server.mjs");
  assert.equal(p.license, "MIT");
  assert.ok(existsSync(new URL("LICENSE", root)));
  assert.match(readFileSync(new URL("LICENSE", root), "utf8"), /^MIT License/);
});

test("/health returns ok and the item count, and unknown paths return 404", async () => {
  const { store, server, base } = await startServer();
  store.saveConfirmed({ site: "north depot", callId: "CA1", author: "Asha", items: [{ kind: "pending", text: "Valve pending" }] });
  const h = await fetch(base + "/health");
  assert.equal(h.status, 200);
  assert.match(h.headers.get("content-type"), /application\/json/);
  assert.deepEqual(await h.json(), { ok: true, items: 1 });
  const missing = await fetch(base + "/does-not-exist");
  assert.equal(missing.status, 404);
  const wrongMethod = await fetch(base + "/health", { method: "POST" });
  assert.equal(wrongMethod.status, 404);
  server.close();
});

test("/api/handovers filters by site and returns every item without a site", async () => {
  const { store, server, base } = await startServer();
  store.saveConfirmed({ site: "north depot", callId: "CA1", author: "Asha", items: [{ kind: "urgent", text: "Pump two leaking" }] });
  store.saveConfirmed({ site: "south yard", callId: "CA2", author: "Ravi", items: [{ kind: "pending", text: "Gate lock pending" }] });
  const north = await (await fetch(base + "/api/handovers?site=north%20depot")).json();
  assert.equal(north.items.length, 1);
  assert.equal(north.items[0].site, "north depot");
  const all = await (await fetch(base + "/api/handovers")).json();
  assert.equal(all.items.length, 2);
  server.close();
});

test("/voice answers GET and POST with the relay TwiML and escapes the host", async () => {
  await withEnv({ PUBLIC_HOST: "handover.example.test", TWILIO_AUTH_TOKEN: undefined }, async () => {
    const { server, base } = await startServer();
    for (const method of ["GET", "POST"]) {
      const r = await fetch(base + "/voice", { method, body: method === "POST" ? "CallSid=CA1" : undefined });
      assert.equal(r.status, 200, method);
      assert.match(r.headers.get("content-type"), /text\/xml/);
      const body = await r.text();
      assert.match(body, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
      assert.match(body, /<ConversationRelay url="wss:\/\/handover\.example\.test\/relay"/);
    }
    server.close();
  });
  await withEnv({ PUBLIC_HOST: 'bad"><Hangup/><!--', TWILIO_AUTH_TOKEN: undefined }, async () => {
    const { server, base } = await startServer();
    const body = await (await fetch(base + "/voice", { method: "POST", body: "" })).text();
    assert.ok(!body.includes("<Hangup/>"), "host must be escaped in TwiML");
    assert.match(body, /&quot;&gt;&lt;Hangup\/&gt;/);
    server.close();
  });
});

test("/voice rejects a missing or wrong signature when TWILIO_AUTH_TOKEN is set, and accepts a valid one", async () => {
  const token = "test-token-not-real";
  await withEnv({ PUBLIC_HOST: "handover.example.test", TWILIO_AUTH_TOKEN: token }, async () => {
    const { server, base } = await startServer();
    const none = await fetch(base + "/voice", { method: "POST", body: "CallSid=CA1" });
    assert.equal(none.status, 403);
    const wrong = await fetch(base + "/voice", { method: "POST", body: "CallSid=CA1", headers: { "x-twilio-signature": "bm90LXZhbGlk" } });
    assert.equal(wrong.status, 403);
    const params = { CallSid: "CA1", From: "caller" };
    const data = "https://handover.example.test/voice" + "CallSidCA1" + "Fromcaller";
    const sig = createHmac("sha1", token).update(data).digest("base64");
    const ok = await fetch(base + "/voice", { method: "POST", body: "CallSid=CA1&From=caller", headers: { "x-twilio-signature": sig } });
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /<ConversationRelay/);
    const tampered = await fetch(base + "/voice", { method: "POST", body: "CallSid=CA2&From=caller", headers: { "x-twilio-signature": sig } });
    assert.equal(tampered.status, 403);
    server.close();
  });
});

test("saved items and done status survive a restart when HANDOVER_DATA is a file", () => {
  const dir = mkdtempSync(join(tmpdir(), "handover-"));
  const file = join(dir, "nested", "handovers.json");
  const a = new HandoverStore(file);
  const saved = a.saveConfirmed({ site: "north depot", callId: "CA1", author: "Asha", items: [{ kind: "urgent", text: "Pump two leaking" }, { kind: "pending", text: "Valve pending" }] });
  assert.equal(saved.length, 2);
  a.markDone("north depot", saved[1].id);

  const b = new HandoverStore(file);
  assert.equal(b.items.length, 2);
  assert.deepEqual(b.openItems("north depot").map((i) => i.text), ["Pump two leaking"]);
  // The duplicate check also survives the restart.
  const again = b.saveConfirmed({ site: "north depot", callId: "CA1", author: "Asha", items: [{ kind: "urgent", text: "Pump two leaking" }] });
  assert.equal(again.length, 0);
  assert.equal(b.items.length, 2);
  assert.ok(!existsSync(file + ".tmp"), "temp file is renamed, not left behind");
});

test("a store without a file keeps items in memory only", () => {
  const s = new HandoverStore();
  s.saveConfirmed({ site: "north depot", callId: "CA1", author: "Asha", items: [{ kind: "pending", text: "Valve pending" }] });
  assert.equal(s.items.length, 1);
  assert.equal(new HandoverStore().items.length, 0);
});
