import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server as SocketIOServer } from 'socket.io';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, Browsers
} from '@whiskeysockets/baileys';
import pino from 'pino';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');
const ALLOWED_NUMBERS = new Map([
  ['923213512243', 'owner'],
  ['923413361897', 'friend']
]);
const SLOT_LABELS = { owner: 'Primary Owner', friend: 'Approved Friend' };
const ADMIN_KEY = process.env.ADMIN_KEY;
if (!ADMIN_KEY || ADMIN_KEY.length < 24) {
  console.error('Set ADMIN_KEY to a random secret of at least 24 characters.');
  process.exit(1);
}

await fs.mkdir(SESSIONS_DIR, { recursive: true });
const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, { cors: { origin: false } });
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const sockets = new Map();       // fixed slot -> { sock, status, phone, pairingCode }
const pending = new Map();       // slot -> in-flight connection promise
const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });

const newId = () => crypto.randomBytes(9).toString('hex');

function emitUpdate(slot, extra = {}) {
  const s = sockets.get(slot);
  io.to('admins').emit('session:update', {
    userId: slot, label: SLOT_LABELS[slot], status: s?.status || 'offline', phone: s?.phone || '',
    ...extra
  });
}
function adminOnly(req, res, next) {
  const key = req.get('x-admin-key') || req.body?.adminKey;
  if (typeof key !== 'string' || key.length !== ADMIN_KEY.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}
function safePhone(phone) {
  return typeof phone === 'string' && /^\d{8,15}$/.test(phone);
}
function publicStatus(userId) {
  const s = sockets.get(userId);
  return { userId, status: s?.status || 'offline', phone: s?.phone || '' };
}

async function startSession(userId, phone = '') {
  if (pending.has(userId)) return pending.get(userId);
  const task = (async () => {
    const authDir = path.join(SESSIONS_DIR, userId);
    await fs.mkdir(authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    let entry = sockets.get(userId);
    if (entry?.sock) {
      try { entry.sock.end(undefined); } catch {}
    }
    entry = { sock: null, status: 'connecting', phone, pairingCode: null };
    sockets.set(userId, entry);
    emitUpdate(userId);

    const sock = makeWASocket({
      auth: state,
      logger,
      browser: Browsers.ubuntu('Aitmad MD Bot API'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false
    });
    entry.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async update => {
      const { connection, lastDisconnect } = update;
      if (connection === 'open') {
        entry.status = 'connected';
        entry.pairingCode = null;
        emitUpdate(userId);
      } else if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        entry.status = 'offline';
        emitUpdate(userId);
        if (code !== DisconnectReason.loggedOut) {
          setTimeout(() => startSession(userId).catch(err => logger.error(err)), 2500);
        } else {
          sockets.delete(userId);
        }
      }
    });
    return entry;
  })();
  pending.set(userId, task);
  try { return await task; }
  finally { pending.delete(userId); }
}

async function getSession(userId) {
  let s = sockets.get(userId);
  if (!s) {
    const authDir = path.join(SESSIONS_DIR, userId);
    try {
      await fs.access(path.join(authDir, 'creds.json'));
      s = await startSession(userId);
    } catch { return null; }
  }
  return s;
}

// Only the two pre-approved phone numbers can create sessions.
app.get('/api/admin/overview', adminOnly, async (_req, res) => {
  const sessions = ['owner', 'friend'].map(slot => ({
    userId: slot, label: SLOT_LABELS[slot], allowedPhone: [...ALLOWED_NUMBERS].find(([, v]) => v === slot)?.[0] || '',
    ...publicStatus(slot)
  }));
  res.json({ totalUsers: 2, connected: sessions.filter(s => s.status === 'connected').length,
    connecting: sessions.filter(s => s.status === 'connecting').length, sessions });
});

app.post('/api/admin/sessions/pair', adminOnly, async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  const slot = ALLOWED_NUMBERS.get(phone);
  if (!slot) return res.status(403).json({ error: 'This number is not on the two-number allowlist.' });
  try {
    let entry = await getSession(slot);
    if (entry?.status === 'connected') return res.status(409).json({ error: 'This approved number is already connected.' });
    if (!entry || !entry.sock) entry = await startSession(slot, phone);
    entry.phone = phone;
    await new Promise(resolve => setTimeout(resolve, 1500));
    const code = await entry.sock.requestPairingCode(phone);
    entry.pairingCode = code;
    emitUpdate(slot);
    res.json({ userId: slot, label: SLOT_LABELS[slot], phone, pairingCode: code,
      instructions: 'On the matching phone: WhatsApp > Linked devices > Link a device > Link with phone number instead.' });
  } catch (err) {
    logger.error({ err, slot }, 'pairing failed');
    res.status(502).json({ error: 'Could not create the real WhatsApp pairing code. Check server logs and try again.' });
  }
});

app.post('/api/admin/sessions/:slot/disconnect', adminOnly, async (req, res) => {
  const slot = req.params.slot;
  if (!['owner', 'friend'].includes(slot)) return res.status(404).json({ error: 'Unknown approved slot.' });
  const s = sockets.get(slot);
  if (s?.sock) { try { await s.sock.logout(); } catch {} }
  sockets.delete(slot);
  await fs.rm(path.join(SESSIONS_DIR, slot), { recursive: true, force: true });
  emitUpdate(slot);
  res.json({ ok: true, status: 'disconnected' });
});

app.get('/api/admin/sessions/status', adminOnly, async (_req, res) => {
  const sessions = await Promise.all(['owner', 'friend'].map(async slot => {
    const s = await getSession(slot);
    return { ...publicStatus(slot), label: SLOT_LABELS[slot], pairingCode: s?.pairingCode || null };
  }));
  res.json({ sessions });
});

io.use((socket, next) => {
  const key = socket.handshake.auth?.adminKey;
  if (typeof key === 'string' && key.length === ADMIN_KEY.length &&
      crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY))) return next();
  next(new Error('Unauthorized'));
});
io.on('connection', socket => {
  socket.join('admins');
  socket.emit('dashboard:snapshot', {
    uptime: process.uptime(),
    sessions: [...sockets.keys()].map(publicStatus)
  });
});

app.get('/health', (_req, res) => res.json({ ok: true, service: 'AITMAD MD BOT API', uptime: Math.floor(process.uptime()) }));
app.get(/.*/, (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

for (const slot of ['owner', 'friend']) {
  const authDir = path.join(SESSIONS_DIR, slot);
  try { await fs.access(path.join(authDir, 'creds.json')); startSession(slot).catch(err => logger.error({ err, slot }, 'session restore failed')); } catch {}
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`AITMAD MD BOT API listening on ${PORT}`);
});
