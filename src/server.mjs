// HTTP server for the status page and the Twilio webhooks, plus the Conversation Relay WebSocket.
// Env: PORT (default 8080), PUBLIC_HOST (host name Twilio calls, for signature checks),
// TWILIO_AUTH_TOKEN (optional; when set, webhook signatures are checked), HANDOVER_DATA (optional file path).
import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { HandoverStore } from "./store.mjs";
import { CallSession } from "./dialog.mjs";
import { acceptKey, encodeClose, encodeText, FrameParser } from "./ws.mjs";

const PORT = Number(process.env.PORT || 8080);
const store = new HandoverStore(process.env.HANDOVER_DATA || null);
export const sessions = new Map();

export function validateTwilioSignature(authToken, url, params, signature) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const expected = createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest();
  let given;
  try { given = Buffer.from(signature || "", "base64"); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function xml(body) {
  return '<?xml version="1.0" encoding="UTF-8"?>' + body;
}

function escapeXml(s) {
  return String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
}

export function relayTwiml(wsUrl) {
  return xml(
    "<Response><Connect><ConversationRelay url=\"" + escapeXml(wsUrl) + "\" welcomeGreeting=\"Shift Handover Line. Who is calling, and which site?\" interruptible=\"speech\" /></Connect></Response>"
  );
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

export function createApp(customStore = store) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, items: customStore.items.length }));
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(readFileSync(new URL("../public/index.html", import.meta.url)));
    }
    if (req.method === "GET" && url.pathname === "/api/handovers") {
      const site = url.searchParams.get("site") || "";
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ items: customStore.all(site) }));
    }
    if (url.pathname === "/voice" && (req.method === "POST" || req.method === "GET")) {
      const body = req.method === "POST" ? await readBody(req) : "";
      const params = Object.fromEntries(new URLSearchParams(body));
      const token = process.env.TWILIO_AUTH_TOKEN;
      if (token) {
        const host = process.env.PUBLIC_HOST || req.headers.host;
        const full = "https://" + host + req.url;
        if (!validateTwilioSignature(token, full, params, req.headers["x-twilio-signature"])) {
          res.writeHead(403, { "content-type": "text/plain" });
          return res.end("Invalid signature");
        }
      }
      const host = process.env.PUBLIC_HOST || req.headers.host;
      res.writeHead(200, { "content-type": "text/xml" });
      return res.end(relayTwiml("wss://" + host + "/relay"));
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  });

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/relay" || !req.headers["sec-websocket-key"]) {
      socket.destroy();
      return;
    }
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        acceptKey(req.headers["sec-websocket-key"]) + "\r\n\r\n"
    );
    let session = null;
    const send = (obj) => socket.write(encodeText(JSON.stringify(obj)));
    const parser = new FrameParser({
      onText: (text) => {
        let msg;
        try { msg = JSON.parse(text); } catch { return; }
        if (msg.type === "setup") {
          session = new CallSession({ callId: msg.callSid || "local", store: customStore });
          sessions.set(session.callId, session);
          return;
        }
        if (!session) return;
        if (msg.type === "prompt" && msg.last !== false) {
          const reply = session.handle(msg.voicePrompt);
          send({ type: "text", token: reply.text, last: true });
          if (reply.end) send({ type: "end" });
          return;
        }
        if (msg.type === "interrupt") {
          session.interrupt();
        }
      },
      onClose: () => {
        if (session) session.hangup();
        socket.end(encodeClose());
      },
      onPing: () => socket.write(Buffer.from([0x8a, 0x00])),
    });
    socket.on("data", (chunk) => parser.push(chunk));
    socket.on("error", () => {});
    socket.on("close", () => { if (session) session.hangup(); });
  });
  return server;
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  createApp().listen(PORT, () => console.log("Shift Handover Line listening on " + PORT));
}
