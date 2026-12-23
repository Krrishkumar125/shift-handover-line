# Deploying Shift Handover Line

The server needs a public HTTPS host that accepts WebSocket connections, because Twilio Conversation Relay connects to `wss://<your-host>/relay`.

## Recommended host: Render free web service

Render web services accept inbound WebSocket connections (Render docs, WebSockets on Render). The Free compute plan gives HTTPS on a `*.onrender.com` host and 750 free instance hours per workspace per month (Render docs, Deploy for Free). Read on 23 Dec 2026.

Limits to plan around:

- A free service spins down after 15 minutes without inbound traffic, including WebSocket messages. The next request takes about one minute to wake it. Open `https://<your-host>/health` a minute before a demo call or a judging call.
- The file system is ephemeral. Saved items are lost on every restart, redeploy or spin-down, even with `HANDOVER_DATA` set. Keep demo calls within one session.

## Steps

1. Create a Render account and connect it to GitHub. Choose the free instance type. Do not pick a paid plan or add a disk.
2. Create a new Web Service from `Krrishkumar125/shift-handover-line`. `render.yaml` sets the build command (`npm test`), the start command (`npm start`) and the health check path (`/health`).
3. After the first deploy, set `PUBLIC_HOST` to the service host name, for example `shift-handover-line.onrender.com`, without `https://`.
4. Check `https://<your-host>/health` returns `{"ok":true,...}`.
5. In the Twilio Console, set the phone number's "A call comes in" webhook to `https://<your-host>/voice` (HTTP POST).
6. After the Twilio account is upgraded, set `TWILIO_AUTH_TOKEN` in the Render environment so webhook signatures are checked. Enter it only in the host's environment settings, never in a file.

## Local check before deploying

```
npm test
PORT=8080 PUBLIC_HOST=localhost:8080 npm start
curl -s http://localhost:8080/health
curl -s -X POST http://localhost:8080/voice -d CallSid=CA1
```

The second curl returns TwiML with `<ConversationRelay url="wss://localhost:8080/relay" ...>`.
