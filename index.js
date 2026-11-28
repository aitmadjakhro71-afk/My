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
const USERS_FILE = path.join(DATA_DIR, 'users.json');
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

const sockets = new Map();       // userId -> { sock, status, phone, pairingCode }
const pending = new Map();       // userId -> in-flight connection promise
const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });

async function readUsers() {
  try { return JSON.parse(await fs.readFile(USERS_FILE, 'utf8')); }
  catch { return {}; }
}
async function writeUsers(users) {
  const temp = USERS_FILE + '.tmp';
  await fs.writeFile(temp, JSON.stringify(users, null, 2), { mode: 0o600 });
  await fs.rename(temp, USERS_FILE);
}
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const newId = () => crypto.randomBytes(9).toString('hex');
const newApiKey = () => 'ait_' + crypto.randomBytes(32).toString('base64url');

function emitUpdate(userId, extra = {}) {
  const s = sockets.get(userId);
  io.to('admins').emit('session:update', {
    userId, status: s?.status || 'offline', phone: s?.phone || '',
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
async function userOnly(req, res, next) {
  const key = req.get('x-api-key');
  if (!key) return res.status(401).json({ error: 'Missing x-api-key' });
  const users = await readUsers();
  const hash = sha(key);
  const entry = Object.entries(users).find(([, u]) => u.keyHash === hash && u.active !== false);
  if (!entry) return res.status(401).json({ error: 'Invalid API key' });
  req.userId = entry[0];
  req.user = entry[1];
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

// Create a user and return their API key once. Admin-only.
app.post('/api/admin/users', adminOnly, async (req, res) => {
  const users = await readUsers();
  const userId = newId();
  const apiKey = newApiKey();
  users[userId] = {
    keyHash: sha(apiKey), active: true,
    createdAt: new Date().toISOString()
  };
  await writeUsers(users);
  res.status(201).json({ userId, apiKey, warning: 'Copy this key now; it is shown only once.' });
});

app.get('/api/admin/overview', adminOnly, async (_req, res) => {
  const users = await readUsers();
  const sessions = Object.keys(users).map(publicStatus);
  res.json({
    totalUsers: Object.keys(users).length,
    connected: sessions.filter(s => s.status === 'connected').length,
    connecting: sessions.filter(s => s.status === 'connecting').length,
    sessions
  });
});

app.post('/api/admin/users/:userId/disable', adminOnly, async (req, res) => {
  const users = await readUsers();
  const u = users[req.params.userId];
  if (!u) return res.status(404).json({ error: 'User not found' });
  u.active = false;
  await writeUsers(users);
  const s = sockets.get(req.params.userId);
  if (s?.sock) { try { s.sock.end(undefined); } catch {} }
  sockets.delete(req.params.userId);
  emitUpdate(req.params.userId);
  res.json({ ok: true });
});

app.post('/api/sessions/pair', userOnly, async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  if (!safePhone(phone)) return res.status(400).json({ error: 'Use country code and 8–15 digits, numbers only.' });
  try {
    let entry = await getSession(req.userId);
    if (entry?.status === 'connected') return res.status(409).json({ error: 'This account is already connected.' });
    if (!entry) entry = await startSession(req.userId, phone);
    entry.phone = phone;
    // Allow the socket a moment to initialize before requesting the code.
    await new Promise(resolve => setTimeout(resolve, 1200));
    const code = await entry.sock.requestPairingCode(phone);
    entry.pairingCode = code;
    emitUpdate(req.userId);
    res.json({ userId: req.userId, pairingCode: code, instructions: 'Enter this code in WhatsApp > Linked devices > Link a device > Link with phone number instead.' });
  } catch (err) {
    logger.error({ err }, 'pairing failed');
    res.status(502).json({ error: 'Could not create pairing code. Wait a moment and try again.' });
  }
});

app.get('/api/sessions/status', userOnly, async (req, res) => {
  const s = await getSession(req.userId);
  res.json({ ...publicStatus(req.userId), pairingCode: s?.pairingCode || null });
});

app.post('/api/messages/send', userOnly, async (req, res) => {
  const to = String(req.body?.to || '').replace(/\D/g, '');
  const message = String(req.body?.message || '');
  if (!safePhone(to) || !message.trim() || message.length > 4000)
    return res.status(400).json({ error: 'Provide a valid destination number and message (max 4000 characters).' });
  const s = await getSession(req.userId);
  if (!s?.sock || s.status !== 'connected')
    return res.status(409).json({ error: 'WhatsApp session is not connected.' });
  try {
    const result = await s.sock.sendMessage(`${to}@s.whatsapp.net`, { text: message });
    res.json({ ok: true, messageId: result?.key?.id || null });
  } catch {
    res.status(502).json({ error: 'Message could not be sent.' });
  }
});

app.delete('/api/sessions', userOnly, async (req, res) => {
  const s = sockets.get(req.userId);
  if (s?.sock) { try { await s.sock.logout(); } catch {} }
  sockets.delete(req.userId);
  await fs.rm(path.join(SESSIONS_DIR, req.userId), { recursive: true, force: true });
  emitUpdate(req.userId);
  res.json({ ok: true, status: 'disconnected' });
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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`AITMAD MD BOT API listening on ${PORT}`);
});
