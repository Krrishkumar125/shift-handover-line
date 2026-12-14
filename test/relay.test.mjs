import assert from "node:assert/strict";
import test from "node:test";
import { connect } from "node:net";
import { randomBytes, createHmac } from "node:crypto";
import { HandoverStore } from "../src/store.mjs";
import { createApp, validateTwilioSignature } from "../src/server.mjs";
import { FrameParser, encodeText } from "../src/ws.mjs";

function maskFrame(text) {
  const payload = Buffer.from(text);
  const mask = randomBytes(4);
  const header = payload.length < 126 ? Buffer.from([0x81, 0x80 | payload.length]) : null;
  if (!header) throw new Error("test messages are short");
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

async function startServer() {
  const store = new HandoverStore();
  const server = createApp(store);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { store, server, port: server.address().port };
}

function openWs(port) {
  return new Promise((resolve, reject) => {
    const sock = connect(port, "127.0.0.1", () => {
      sock.write("GET /relay HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + randomBytes(16).toString("base64") + "\r\nSec-WebSocket-Version: 13\r\n\r\n");
    });
    const messages = [];
    const waiters = [];
    let upgraded = false;
    let buffer = Buffer.alloc(0);
    const parser = new FrameParser({
      onText: (t) => {
        const msg = JSON.parse(t);
        if (waiters.length) waiters.shift()(msg); else messages.push(msg);
      },
    });
    sock.on("data", (chunk) => {
      if (!upgraded) {
        buffer = Buffer.concat([buffer, chunk]);
        const end = buffer.indexOf("\r\n\r\n");
        if (end === -1) return;
        upgraded = true;
        parser.push(buffer.subarray(end + 4));
        resolve(api);
        return;
      }
      parser.push(chunk);
    });
    sock.on("error", reject);
    const api = {
      sock,
      send: (obj) => sock.write(maskFrame(JSON.stringify(obj))),
      next: () => new Promise((r) => (messages.length ? r(messages.shift()) : waiters.push(r))),
    };
  });
}

test("server encodes and parses a text frame round trip", () => {
  const got = [];
  const p = new FrameParser({ onText: (t) => got.push(t) });
  p.push(encodeText("hello"));
  assert.deepEqual(got, ["hello"]);
});

test("Conversation Relay session runs a handover end to end over WebSocket", async () => {
  const { store, server, port } = await startServer();
  const ws = await openWs(port);
  ws.send({ type: "setup", callSid: "CA100" });
  for (const said of ["This is Asha from North Depot", "leave a handover", "Pump two was fixed. Valve pending. Finished."]) {
    ws.send({ type: "prompt", voicePrompt: said, last: true });
    await ws.next();
  }
  assert.equal(store.items.length, 0, "nothing saved before confirmation");
  ws.send({ type: "prompt", voicePrompt: "yes", last: true });
  const saved = await ws.next();
  assert.match(saved.token, /Saved 2 items/);
  assert.equal(store.items.length, 2);

  ws.send({ type: "prompt", voicePrompt: "hear what is open", last: true });
  const brief = await ws.next();
  assert.match(brief.token, /1 open item/);

  const res = await fetch("http://127.0.0.1:" + port + "/api/handovers?site=north%20depot");
  const data = await res.json();
  assert.equal(data.items.length, 2);
  ws.sock.destroy();
  server.close();
});

test("voice webhook returns ConversationRelay TwiML, health returns 200", async () => {
  const { server, port } = await startServer();
  const voice = await fetch("http://127.0.0.1:" + port + "/voice", { method: "POST", body: "CallSid=CA1" });
  assert.equal(voice.status, 200);
  const body = await voice.text();
  assert.match(body, /<ConversationRelay url="wss:\/\/127.0.0.1:\d+\/relay"/);
  const health = await fetch("http://127.0.0.1:" + port + "/health");
  assert.equal(health.status, 200);
  const page = await fetch("http://127.0.0.1:" + port + "/");
  assert.equal(page.status, 200);
  server.close();
});

test("Twilio signature check accepts a valid signature and rejects a changed one", () => {
  const token = "test-token-not-real";
  const url = "https://example.test/voice";
  const params = { CallSid: "CA1", From: "x" };
  const data = url + "CallSidCA1Fromx";
  const sig = createHmac("sha1", token).update(data).digest("base64");
  assert.equal(validateTwilioSignature(token, url, params, sig), true);
  assert.equal(validateTwilioSignature(token, url, { ...params, From: "y" }, sig), false);
});
