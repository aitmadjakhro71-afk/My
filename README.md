# AITMAD MD BOT API — Two-number private pairing

## Approved WhatsApp numbers
- Primary owner: `923213512243` (the supplied `03213512243` number in international format)
- Approved friend: `923413361897`

The pairing endpoint rejects every other number. The website requires the server `ADMIN_KEY`; keep it private and use HTTPS. The owner/friend slots have separate Baileys auth folders under `DATA_DIR/sessions`.

## Requirements and deploy
- Node.js 20+
- Persistent volume mounted at `/data`
- Environment: `PORT=3000`, `DATA_DIR=/data`, and a random `ADMIN_KEY` of at least 24 characters
- Install with `npm install`; start with `npm start`. Use one server instance and persistent `/data` storage.

Open the website, enter `ADMIN_KEY`, select one of the two approved phone numbers, and click **Generate real pairing code**. On the matching phone, open WhatsApp → Linked devices → Link a device → Link with phone number instead.

## API
- `POST /api/admin/sessions/pair` — admin-authenticated; JSON `{ "phone": "923213512243" }`
- `GET /api/admin/overview` — admin-authenticated dashboard snapshot
- `GET /api/admin/sessions/status` — admin-authenticated session status
- `POST /api/admin/sessions/:slot/disconnect` — admin-authenticated; slot is `owner` or `friend`
- `GET /health` — basic health check

All pairing and dashboard endpoints require `x-admin-key`. Do not put the key in public source control or share it. This project currently contains the connection/API service, not the full WhatsApp command-handler bot; the command menu must be integrated into the Baileys message handler separately.

Baileys is an unofficial WhatsApp Web library. Use only with the account holder's consent, follow WhatsApp rules, and avoid unsolicited/bulk messaging. Keep one server replica and persistent storage so sessions are not lost.


Pairing diagnostics: each successful code generation is printed to the private server console. Treat server logs as secrets because they contain a live pairing code. Repeated pairing requests replace a stale unregistered socket; already-registered sessions must be disconnected/reset before requesting a new pairing code.
