import 'dotenv/config';
import * as baileys from '@whiskeysockets/baileys';

// Support both Baileys ESM export shapes (default and named exports).
const makeWASocket = [
  baileys.default,
  baileys.makeWASocket,
  baileys.default?.default
].find(value => typeof value === 'function');

const useMultiFileAuthState =
  baileys.useMultiFileAuthState ?? baileys.default?.useMultiFileAuthState;

const DisconnectReason =
  baileys.DisconnectReason ?? baileys.default?.DisconnectReason;

if (typeof makeWASocket !== 'function') {
  throw new TypeError(
    `Baileys socket export is not a function. Available exports: ${Object.keys(baileys).join(', ')}`
  );
}
if (typeof useMultiFileAuthState !== 'function') {
  throw new TypeError('Baileys useMultiFileAuthState export is missing.');
}
import pino from 'pino';
import fs from 'node:fs/promises';

const phone = String(process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
const authDir = process.env.AUTH_DIR || '/data/auth_info';
const logger = pino({ level: 'silent' });

if (!/^\d{10,15}$/.test(phone)) {
  console.error('PAIRING_NUMBER is missing or invalid. Use country code + number, digits only.');
  process.exit(1);
}

let reconnectTimer;
let starting = false;
let connectedNoticeSent = false;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startBot() {
  if (starting) return;
  starting = true;

  try {
    await fs.mkdir(authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    const sock = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: ['Aitmad MD Bot', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false
    });

    sock.ev.on('creds.update', saveCreds);

    // Register connection listeners BEFORE requesting the pairing code.
    sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
      if (connection === 'open') {
        starting = false;

        if (!connectedNoticeSent) {
          connectedNoticeSent = true;
          try {
            await sock.sendMessage(`${phone}@s.whatsapp.net`, {
              text: '✅ Aitmad MD Bot successfully connected to WhatsApp.'
            });
          } catch {
            // Connection remains active even if the notification cannot be sent.
          }
        }
        return;
      }

      if (connection === 'close') {
        starting = false;
        connectedNoticeSent = false;

        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) {
          console.error('WhatsApp session logged out. Clear the saved session only if you intend to pair again.');
          return;
        }

        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          startBot().catch(err => console.error('Reconnect failed:', err?.message || err));
        }, 3000);
      }
    });

    if (!state.creds.registered) {
      await delay(2000);
      try {
        const code = await sock.requestPairingCode(phone);
        // Successful startup output: pairing code only.
        process.stdout.write(`${code}\n`);
      } catch (err) {
        starting = false;
        console.error('Pairing code request failed:', err?.message || String(err));
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          startBot().catch(e => console.error('Retry failed:', e?.message || e));
        }, 10000);
      }
    }
  } catch (err) {
    starting = false;
    console.error('Bot startup failed:', err?.message || String(err));
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      startBot().catch(e => console.error('Retry failed:', e?.message || e));
    }, 10000);
  }
}

startBot().catch(err => {
  console.error('Fatal startup error:', err?.message || err);
  process.exitCode = 1;
});
