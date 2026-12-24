# Shift Handover Line

A phone line for shift handovers. A worker calls at the end of a shift and says what is done, what is still pending and what is urgent. The line reads the handover back, and saves it only after the caller says yes. The next shift calls the same number and hears the open items, urgent first, and can mark an item done by saying its number.

Status: core call flow and Conversation Relay server, tested locally. Not yet connected to a Twilio phone number.

## Why it is built this way

- Nothing is saved until the caller confirms the read-back.
- Each confirmed item is stored once, keyed by site, call id and text. A retried turn or a repeated confirmation does not create a duplicate.
- A dropped call before confirmation saves nothing. The caller can redial and leave the handover again.
- If the caller talks over the line, the draft and the current step are kept.
- Sites are kept apart: a caller at one site never hears another site's items.

## Run it

Requires Node.js 22 or newer. No packages to install.

```
npm test
npm start
```

Then open http://localhost:8080/ for the handover board. The board lists items saved by phone, urgent first.

## Connect Twilio Conversation Relay

1. Expose the server on a public HTTPS host that supports WebSockets.
2. In the Twilio Console, set the phone number's "A call comes in" webhook to `https://<your-host>/voice` (HTTP POST).
3. Set `PUBLIC_HOST` to `<your-host>`.
4. Optionally set `TWILIO_AUTH_TOKEN` to check the `X-Twilio-Signature` header on webhook requests. Keep it in the environment, never in a file.
5. Optionally set `HANDOVER_DATA` to a file path so saved items survive a restart.

The webhook returns TwiML that connects the call to `wss://<your-host>/relay`. The server handles the Conversation Relay `setup`, `prompt` and `interrupt` messages and replies with `text` messages.

## Environment variables

| Name | Purpose |
|---|---|
| `PORT` | HTTP port, default 8080 |
| `PUBLIC_HOST` | Public host name Twilio calls |
| `TWILIO_AUTH_TOKEN` | Optional, enables webhook signature checks |
| `HANDOVER_DATA` | Optional file path for saved items |

## Tests

`npm test` runs 23 tests: confirmation before saving, discarding on "no", dropped calls, duplicate confirmation, urgent-first read-back, marking items done, site separation, interruptions, an end-to-end Conversation Relay session over WebSocket, the webhook TwiML, the signature check, the `/health` and `/voice` edge cases, signature rejection on the webhook, saved items surviving a restart from `HANDOVER_DATA`, and the Render config and license.

## Data

All names and sites in the demo are made up.

## License

MIT. See LICENSE. The license file is at the top level of the repository.
