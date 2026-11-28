import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server as SocketIOServer } from 'socket.io';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, Browsers } from '@whiskeysockets/baileys';
import pino from 'pino';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
const ADMIN_KEY = process.env.ADMIN_KEY;
const ALLOWED_NUMBERS = new Map([
  ['923213512243', 'owner'],
  ['923413361897', 'friend']
]);
const SLOT_LABELS = { owner: 'Primary Owner', friend: 'Approved Friend' };

if (!ADMIN_KEY || ADMIN_KEY.length < 24) {
  console.error('[FATAL] Set ADMIN_KEY to a random secret of at least 24 characters.');
  process.exit(1);
}
await fs.mkdir(SESSIONS_DIR, { recursive: true });

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server);
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const sessions = new Map();
const pending = new Map();
const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });

function adminOnly(req, res, next) {
  const key = req.get('x-admin-key') || req.body?.adminKey;
  if (typeof key !== 'string' || key.length !== ADMIN_KEY.length ||
      !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY))) {
    return res.status(401).json({ error: 'Unauthorized: invalid admin key.' });
  }
  next();
}
function emitUpdate(slot) {
  const s = sessions.get(slot);
  io.to('admins').emit('session:update', {
    userId: slot, label: SLOT_LABELS[slot], status: s?.status || 'offline',
    phone: s?.phone || ''
  });
}
function publicStatus(slot) {
  const s = sessions.get(slot);
  return { userId: slot, label: SLOT_LABELS[slot], status: s?.status || 'offline',
    phone: s?.phone || Array.from(ALLOWED_NUMBERS.entries()).find(([, v]) => v === slot)?.[0] || '' };
}
function validPhone(value) {
  return typeof value === 'string' && /^\d{8,15}$/.test(value);
}
async function closeSocket(entry) {
  if (!entry?.sock) return;
  entry.intentionalClose = true;
  try { entry.sock.end(new Error('Replacing stale pairing socket')); } catch {}
}
async function createSession(slot, phone, authState) {
  const entry = { sock: null, status: 'connecting', phone, pairingCode: null,
    registered: Boolean(authState.state.creds.registered), intentionalClose: false };
  sessions.set(slot, entry);
  const sock = makeWASocket({
    auth: authState.state,
    logger,
    browser: Browsers.ubuntu('Aitmad MD Bot'),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    connectTimeoutMs: 30000,
    defaultQueryTimeoutMs: 30000
  });
  entry.sock = sock;
  sock.ev.on('creds.update', authState.saveCreds);
  sock.ev.on('connection.update', update => {
    if (sessions.get(slot) !== entry) return;
    if (update.connection === 'open') {
      entry.status = 'connected';
      entry.registered = true;
      entry.pairingCode = null;
      console.log(`[${SLOT_LABELS[slot]}] WhatsApp connected successfully.`);
      emitUpdate(slot);
    } else if (update.connection === 'connecting') {
      entry.status = 'connecting';
      emitUpdate(slot);
    } else if (update.connection === 'close') {
      const statusCode = update.lastDisconnect?.error?.output?.statusCode;
      entry.status = 'offline';
      emitUpdate(slot);
      console.error(`[${SLOT_LABELS[slot]}] Connection closed. statusCode=${statusCode ?? 'unknown'}`);
      if (!entry.intentionalClose && statusCode !== DisconnectReason.loggedOut) {
        setTimeout(() => {
          if (sessions.get(slot) === entry && !pending.has(slot)) {
            startRestoredSession(slot).catch(err => logger.error({ err, slot }, 'reconnect failed'));
          }
        }, 4000);
      } else if (statusCode === DisconnectReason.loggedOut) {
        sessions.delete(slot);
      }
    }
  });
  return entry;
}
async function startRestoredSession(slot) {
  if (pending.has(slot)) return pending.get(slot);
  const task = (async () => {
    const dir = path.join(SESSIONS_DIR, slot);
    const authState = await useMultiFileAuthState(dir);
    return createSession(slot, '', authState);
  })();
  pending.set(slot, task);
  try { return await task; } finally { pending.delete(slot); }
}
async function loadExistingSession(slot) {
  const current = sessions.get(slot);
  if (current) return current;
  const credsPath = path.join(SESSIONS_DIR, slot, 'creds.json');
  try { await fs.access(credsPath); return await startRestoredSession(slot); }
  catch { return null; }
}
async function waitForConnectionStarting(entry, timeoutMs = 15000) {
  if (!entry.sock) throw new Error('WhatsApp socket was not created.');
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.sock.ev.off('connection.update', onUpdate);
      err ? reject(err) : resolve();
    };
    const onUpdate = u => {
      if (u.connection === 'connecting' || u.qr) finish();
      if (u.connection === 'close') finish(new Error('WhatsApp closed the connection before pairing could start.'));
    };
    const timer = setTimeout(() => finish(new Error('Timed out waiting for WhatsApp socket initialization.')), timeoutMs);
    entry.sock.ev.on('connection.update', onUpdate);
  });
  // Small settling period after the transport begins connecting.
  await new Promise(r => setTimeout(r, 1200));
}
async function getFreshPairingSocket(slot, phone) {
  const old = sessions.get(slot);
  if (old?.status === 'connected') throw new Error('This approved number is already connected.');
  if (old) await closeSocket(old);
  const dir = path.join(SESSIONS_DIR, slot);
  await fs.mkdir(dir, { recursive: true });
  const authState = await useMultiFileAuthState(dir);
  if (authState.state.creds.registered) {
    throw new Error('This number already has saved WhatsApp credentials. Use the existing session or disconnect it before pairing again.');
  }
  const entry = await createSession(slot, phone, authState);
  await waitForConnectionStarting(entry);
  return entry;
}

app.get('/health', (_req, res) => res.json({ ok: true, service: 'AITMAD MD BOT API', uptime: Math.floor(process.uptime()) }));
app.get('/api/admin/overview', adminOnly, (_req, res) => {
  const list = ['owner', 'friend'].map(publicStatus);
  res.json({ totalUsers: 2, connected: list.filter(x => x.status === 'connected').length,
    connecting: list.filter(x => x.status === 'connecting').length, sessions: list });
});
app.get('/api/admin/sessions/status', adminOnly, (_req, res) => {
  res.json({ sessions: ['owner', 'friend'].map(slot => ({
    ...publicStatus(slot), pairingCode: sessions.get(slot)?.pairingCode || null
  })) });
});
app.post('/api/admin/sessions/pair', adminOnly, async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  const slot = ALLOWED_NUMBERS.get(phone);
  if (!slot) return res.status(403).json({ error: 'This number is not on the approved two-number allowlist.' });
  if (pending.has(slot)) return res.status(409).json({ error: 'A pairing request is already running for this number. Wait for it to finish.' });
  const task = (async () => {
    try {
      const entry = await getFreshPairingSocket(slot, phone);
      const code = await entry.sock.requestPairingCode(phone);
      if (!code || sessions.get(slot) !== entry) throw new Error('WhatsApp did not return a pairing code.');
      entry.pairingCode = code;
      entry.status = 'pairing';
      console.log(`\n[${SLOT_LABELS[slot]}] Pairing code generated for ${phone}: ${code}\n`);
      console.log(`[${SLOT_LABELS[slot]}] Enter this code in WhatsApp Linked devices → Link with phone number instead.`);
      emitUpdate(slot);
      return res.json({ userId: slot, label: SLOT_LABELS[slot], phone, pairingCode: code,
        instructions: 'On the matching phone: WhatsApp > Linked devices > Link a device > Link with phone number instead.' });
    } catch (err) {
      logger.error({ err, slot }, 'pairing failed');
      console.error(`[${SLOT_LABELS[slot]}] Pairing failed: ${err?.message || err}`);
      const current = sessions.get(slot);
      if (current && current.status !== 'connected') {
        await closeSocket(current);
        sessions.delete(slot);
        emitUpdate(slot);
      }
      return res.status(502).json({ error: err?.message || 'Could not create a real WhatsApp pairing code. Check server logs.' });
    }
  })();
  pending.set(slot, task);
  try { await task; } finally { pending.delete(slot); }
});
app.post('/api/admin/sessions/:slot/disconnect', adminOnly, async (req, res) => {
  const slot = req.params.slot;
  if (!['owner', 'friend'].includes(slot)) return res.status(404).json({ error: 'Unknown approved slot.' });
  const s = sessions.get(slot);
  if (s?.sock) { s.intentionalClose = true; try { await s.sock.logout(); } catch {} }
  sessions.delete(slot);
  await fs.rm(path.join(SESSIONS_DIR, slot), { recursive: true, force: true });
  emitUpdate(slot);
  res.json({ ok: true, status: 'disconnected' });
});
app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
app.get(/.*/, (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

for (const slot of ['owner', 'friend']) {
  loadExistingSession(slot).then(s => {
    if (s) console.log(`[${SLOT_LABELS[slot]}] Restoring saved WhatsApp session…`);
  }).catch(err => logger.error({ err, slot }, 'session restore failed'));
}
server.listen(PORT, '0.0.0.0', () => console.log(`AITMAD MD BOT API listening on ${PORT}`));
