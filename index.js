import 'dotenv/config';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason
} from '@whiskeysockets/baileys';
import pino from 'pino';
import fs from 'node:fs/promises';

const phone = String(process.env.PAIRING_NUMBER || '923213512243').replace(/\D/g, '');
const authDir = process.env.AUTH_DIR || '/data/auth_info';
const silentLogger = pino({ level: 'silent' });

if (!phone || phone.length < 10) {
  process.exit(0);
}

let starting = false;
let reconnectTimer;

async function startBot() {
  if (starting) return;
  starting = true;

  try {
    await fs.mkdir(authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    const sock = makeWASocket({
      auth: state,
      logger: silentLogger,
      printQRInTerminal: false,
      browser: ['Aitmad MD Bot', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false
    });

    sock.ev.on('creds.update', saveCreds);

    // Pairing code is the only thing this app writes to the console.
    if (!state.creds.registered) {
      await new Promise(resolve => setTimeout(resolve, 2500));
      try {
        const code = await sock.requestPairingCode(phone);
        process.stdout.write(`${code}\n`);
      } catch {
        // Keep the console silent if WhatsApp refuses the pairing request.
      }
    }

    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
      if (connection === 'open') {
        starting = false;
        return;
      }

      if (connection === 'close') {
        starting = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) return;

        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          startBot().catch(() => {});
        }, 3000);
      }
    });

    // Prevent unhandled socket errors from printing extra console output.
    sock.ev.on('error', () => {});
  } catch {
    starting = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      startBot().catch(() => {});
    }, 5000);
  }
}

startBot().catch(() => {});
