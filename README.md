# AITMAD MD BOT API

Railway-ready starter for a consent-based multi-user WhatsApp Web connection service using Baileys.

## Requirements
- Node.js 20+
- A persistent Railway Volume mounted at `/data`
- `ADMIN_KEY`: random secret, at least 24 characters
- `DATA_DIR=/data`

## Deploy
1. Upload this project to a private GitHub repository.
2. Create a Railway service from the repository.
3. Set the environment variables above.
4. Add a Railway Volume mounted at `/data`.
5. Deploy with start command `npm start`.
6. Open the public domain. Enter `ADMIN_KEY` in the dashboard.
7. Click **Create user**. Copy the generated API key; it is displayed once.

## User API
All endpoints require `x-api-key` belonging to that user.

### Create pairing code
`POST /api/sessions/pair`
```json
{ "phone": "31612345678" }
```
Phone must contain country code and digits only. The account owner must enter the returned code in WhatsApp > Linked devices > Link a device > Link with phone number instead.

### Check status
`GET /api/sessions/status`

### Send a text message
`POST /api/messages/send`
```json
{ "to": "31612345678", "message": "Hello" }
```

### Disconnect and delete that user's local session
`DELETE /api/sessions`

## Important limitations / production hardening
- This is a starter implementation, not a fully audited production service.
- Baileys is an unofficial WhatsApp Web library and may break when WhatsApp changes its protocol. Use responsibly; do not spam or send unsolicited bulk messages.
- Use only accounts whose owners explicitly authorize linking. Users should be able to disconnect at any time.
- `useMultiFileAuthState` is convenient for a starter, but Baileys documentation recommends a database-backed auth store for production. The `/data` volume is essential here; ephemeral filesystems lose sessions.
- Keep `ADMIN_KEY`, user API keys, and `/data/sessions` private. Do not commit `data/` or publish API keys in browser code.
- Add HTTPS, rate limiting, per-user quotas, encrypted session storage, audit logs, backups, and a proper user login/consent flow before opening this service to the public.
- Run a single application replica unless you implement distributed session ownership/locking. Two replicas must never open the same WhatsApp session simultaneously.
- Pairing-code endpoint is rate-limited only by your hosting/network at this starter stage; add application-level per-user throttling before public launch.
