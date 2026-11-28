import 'dotenv/config';
import http from 'node:http';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  Browsers,
  jidNormalizedUser
} from '@whiskeysockets/baileys';

const BOT_NAME = 'Aitmad MD Bot';
const OWNER_NAME = process.env.OWNER_NAME || 'Aitmad';
const OWNER_NUMBER = digits(process.env.OWNER_NUMBER || '');
const PAIRING_NUMBER = digits(process.env.PAIRING_NUMBER || '');
const PREFIX_DEFAULT = process.env.PREFIX || '.';
const AUTH_DIR = process.env.AUTH_DIR || '/data/auth_info';
const DATA_DIR = process.env.DATA_DIR || '/data';
const PORT = Number(process.env.PORT || 3000);
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

function digits(value) { return String(value || '').replace(/\D/g, ''); }
function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${d}d ${h}h ${m}m ${s}s`;
}
function safeError(err) {
  return String(err?.message || err || 'Unknown error').slice(0, 240);
}

const startedAt = Date.now();
const stats = { commands: 0, errors: 0, reconnects: 0, messages: 0 };
const state = {
  sock: null,
  connected: false,
  reconnecting: false,
  prefix: PREFIX_DEFAULT,
  mode: 'public',
  autoread: false,
  autotyping: false,
  autoreact: false,
  antilink: false,
  welcome: false,
  goodbye: false,
  groupWarnings: new Map()
};

function ensureDirs() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
function loadSettings() {
  try {
    const file = path.join(DATA_DIR, 'settings.json');
    if (fs.existsSync(file)) Object.assign(state, JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) { logger.warn({ err: safeError(e) }, 'Could not load settings'); }
}
function saveSettings() {
  const data = {
    prefix: state.prefix, mode: state.mode, autoread: state.autoread,
    autotyping: state.autotyping, autoreact: state.autoreact,
    antilink: state.antilink, welcome: state.welcome, goodbye: state.goodbye
  };
  fs.writeFileSync(path.join(DATA_DIR, 'settings.json'), JSON.stringify(data, null, 2));
}
function textOf(msg) {
  const m = msg.message || {};
  return m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption || '';
}
function senderJid(msg) {
  return jidNormalizedUser(msg.key.participant || msg.key.remoteJid || '');
}
function isGroup(jid) { return jid.endsWith('@g.us'); }
function getMentioned(msg) {
  return msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
}
function quotedMessage(msg) {
  return msg.message?.extendedTextMessage?.contextInfo?.quotedMessage || null;
}
function quotedParticipant(msg) {
  return msg.message?.extendedTextMessage?.contextInfo?.participant || null;
}
function menu() {
  return `╭━━━〔 👑 *Aitmad* 〕━━━┈⊷
┃ 👤 *Owner:* ${OWNER_NAME}
┃ 🌍 *Mode:* ${state.mode.toUpperCase()}  •  ⚡ *Prefix:* ${state.prefix}
┃ ⏱️ *Uptime:* ${formatUptime((Date.now()-startedAt)/1000)}
┃ 🔗 *Channel:* https://whatsapp.com/channel/0029Vb9IEavFi8xUGtXO5K2p
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ CORE 〕━━━┈⊷
┃ *.menu*  *.ping*  *.alive*
┃ *.owner*  *.runtime*  *.info*
┃ *.health*  *.pair*
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ GROUP ADMIN 〕━━━┈⊷
┃ *.add* *.kick* *.promote* *.demote*
┃ *.mute* *.unmute* *.tagall* *.hidetag*
┃ *.antilink* *.welcome* *.goodbye*
┃ *.setdesc* *.setname* *.linkgc*
┃ *.listadmin* *.warn* *.resetwarn*
┃ *.groupinfo* *.revoke* *.open* *.close*
┃ *.disappearing*
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ OWNER 〕━━━┈⊷
┃ *.public* *.self* *.mode*
┃ *.prefix* *.autoread* *.autotyping*
┃ *.autoreact* *.setbio* *.restart*
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ TOOLS & FUN 〕━━━┈⊷
┃ *.calc* *.define* *.joke* *.trivia*
┃ *.truth* *.dare* *.coinflip* *.dice*
┃ *.riddle* *.8ball* *.compliment*
┃ *.motivate* *.shayari* *.goodnight*
╰━━━━━━━━━━━━━━━━━━┈⊷

_— 𝐀𝐢𝐭𝐦𝐚𝐝 • Made by 𝐀𝐢𝐭𝐦𝐚𝐝_

Note: Downloader, AI, image, anime and external-service commands need their own API credentials and integrations.`;
}
async function reply(sock, jid, text, msg) {
  return sock.sendMessage(jid, { text }, { quoted: msg });
}
async function groupContext(sock, msg) {
  const jid = msg.key.remoteJid;
  if (!isGroup(jid)) throw new Error('یہ کمانڈ صرف گروپ میں چلتی ہے۔');
  const metadata = await sock.groupMetadata(jid);
  const sender = senderJid(msg);
  const botJid = jidNormalizedUser(sock.user.id);
  const admins = metadata.participants.filter(p => p.admin).map(p => jidNormalizedUser(p.id));
  const isSenderAdmin = admins.includes(sender);
  const isBotAdmin = admins.includes(botJid);
  if (!isSenderAdmin && !isOwner(sender)) throw new Error('صرف Group Admin یا Owner یہ کمانڈ استعمال کر سکتا ہے۔');
  if (!isBotAdmin) throw new Error('پہلے Bot کو Group Admin بنائیں۔');
  return { jid, metadata, admins, isBotAdmin, isSenderAdmin };
}
function isOwner(jid) {
  const number = digits(jid.split('@')[0].split(':')[0]);
  return Boolean(OWNER_NUMBER && number === OWNER_NUMBER);
}
async function groupAction(sock, msg, action) {
  const { jid } = await groupContext(sock, msg);
  const targets = getMentioned(msg);
  const quoted = quotedParticipant(msg);
  const list = targets.length ? targets : (quoted ? [quoted] : []);
  if (!list.length) throw new Error('کسی ممبر کو mention کریں یا اس کے message پر reply کریں۔');
  await sock.groupParticipantsUpdate(jid, list, action);
  return `Done: ${action} (${list.length})`;
}
async function handleCommand(sock, msg, command, args, body) {
  const jid = msg.key.remoteJid;
  const sender = senderJid(msg);
  const owner = isOwner(sender);
  const groupOnly = ['add','kick','promote','demote','mute','unmute','tagall','hidetag','antilink','welcome','goodbye','setdesc','setname','linkgc','listadmin','warn','resetwarn','groupinfo','revoke','open','close','disappearing'];
  if (state.mode === 'self' && !owner) return;

  if (['menu','help','newmenu','renewedhelp'].includes(command)) return reply(sock, jid, menu(), msg);
  if (command === 'ping') return reply(sock, jid, `Pong! ${Date.now() - (msg.messageTimestamp?.low || Date.now())}ms`, msg);
  if (command === 'alive') return reply(sock, jid, `✅ ${BOT_NAME} is online.\nUptime: ${formatUptime((Date.now()-startedAt)/1000)}`, msg);
  if (command === 'runtime') return reply(sock, jid, `⏱️ ${formatUptime((Date.now()-startedAt)/1000)}`, msg);
  if (command === 'owner') return reply(sock, jid, `👑 ${OWNER_NAME}${OWNER_NUMBER ? `\nwa.me/${OWNER_NUMBER}` : ''}`, msg);
  if (command === 'info') return reply(sock, jid, `${BOT_NAME}\nBaileys WhatsApp Web client\nPrefix: ${state.prefix}\nMode: ${state.mode}`, msg);
  if (command === 'health') return reply(sock, jid,
    `╭─〔 HEALTH 〕\n┃ Connected: ${state.connected}\n┃ Uptime: ${formatUptime((Date.now()-startedAt)/1000)}\n┃ Commands: ${stats.commands}\n┃ Messages: ${stats.messages}\n┃ Errors: ${stats.errors}\n┃ Reconnects: ${stats.reconnects}\n┃ RAM: ${Math.round(process.memoryUsage().rss/1024/1024)} MB\n╰────────`, msg);
  if (command === 'pair') return reply(sock, jid,
    `Pairing is requested during startup and printed in the Railway deployment logs.\nSet PAIRING_NUMBER with country code (digits only), then redeploy. Never share your pairing code.`, msg);

  if (['public','self','mode','prefix','autoread','autotyping','autoreact','setbio','restart'].includes(command) && !owner)
    return reply(sock, jid, '⛔ یہ Owner-only command ہے۔', msg);

  if (command === 'public' || command === 'self') {
    state.mode = command; saveSettings(); return reply(sock, jid, `Mode: ${state.mode}`, msg);
  }
  if (command === 'mode') {
    const value = (args[0] || '').toLowerCase();
    if (!['public','self'].includes(value)) return reply(sock, jid, 'Usage: .mode public/self', msg);
    state.mode = value; saveSettings(); return reply(sock, jid, `Mode: ${value}`, msg);
  }
  if (command === 'prefix') {
    if (!args[0] || args[0].length > 3) return reply(sock, jid, 'Usage: .prefix !', msg);
    state.prefix = args[0]; saveSettings(); return reply(sock, jid, `Prefix changed to ${state.prefix}`, msg);
  }
  if (['autoread','autotyping','autoreact'].includes(command)) {
    const val = (args[0] || '').toLowerCase();
    if (!['on','off'].includes(val)) return reply(sock, jid, `Usage: .${command} on/off`, msg);
    state[command] = val === 'on'; saveSettings(); return reply(sock, jid, `${command}: ${val}`, msg);
  }
  if (command === 'setbio') {
    const bio = args.join(' ').slice(0, 139);
    if (!bio) return reply(sock, jid, 'Usage: .setbio your bio', msg);
    await sock.updateProfileStatus(bio); return reply(sock, jid, 'Bio updated.', msg);
  }
  if (command === 'restart') {
    await reply(sock, jid, 'Restarting service…', msg);
    setTimeout(() => process.exit(0), 700);
    return;
  }

  if (groupOnly.includes(command)) {
    const ctx = await groupContext(sock, msg);
    if (command === 'add') return reply(sock, jid, await groupAction(sock, msg, 'add'), msg);
    if (command === 'kick') return reply(sock, jid, await groupAction(sock, msg, 'remove'), msg);
    if (command === 'promote') return reply(sock, jid, await groupAction(sock, msg, 'promote'), msg);
    if (command === 'demote') return reply(sock, jid, await groupAction(sock, msg, 'demote'), msg);
    if (command === 'mute') { await sock.groupSettingUpdate(jid, 'announcement'); return reply(sock,jid,'Group is now admin-only.',msg); }
    if (command === 'unmute' || command === 'open') { await sock.groupSettingUpdate(jid, 'not_announcement'); return reply(sock,jid,'Group is open to members.',msg); }
    if (command === 'close') { await sock.groupSettingUpdate(jid, 'announcement'); return reply(sock,jid,'Group is now admin-only.',msg); }
    if (command === 'tagall' || command === 'hidetag') {
      const mentions = ctx.metadata.participants.map(p => p.id);
      const text = args.join(' ') || 'Attention everyone';
      return sock.sendMessage(jid, { text: `${command === 'tagall' ? mentions.map(x=>'@'+x.split('@')[0]).join(' ')+'\n' : ''}${text}`, mentions }, { quoted: msg });
    }
    if (command === 'listadmin') return reply(sock, jid, ctx.metadata.participants.filter(p=>p.admin).map(p=>'• @'+p.id.split('@')[0]).join('\n') || 'No admins', msg);
    if (command === 'groupinfo') return reply(sock,jid,`Name: ${ctx.metadata.subject}\nMembers: ${ctx.metadata.participants.length}\nAdmins: ${ctx.admins.length}`,msg);
    if (command === 'linkgc') {
      const code = await sock.groupInviteCode(jid);
      return reply(sock,jid,`https://chat.whatsapp.com/${code}`,msg);
    }
    if (command === 'revoke') { await sock.groupRevokeInvite(jid); return reply(sock,jid,'Invite link reset.',msg); }
    if (command === 'setname') {
      const value = args.join(' ').slice(0,100); if (!value) return reply(sock,jid,'Usage: .setname New name',msg);
      await sock.groupUpdateSubject(jid,value); return reply(sock,jid,'Group name updated.',msg);
    }
    if (command === 'setdesc') {
      const value = args.join(' ').slice(0,500); if (!value) return reply(sock,jid,'Usage: .setdesc description',msg);
      await sock.groupUpdateDescription(jid,value); return reply(sock,jid,'Group description updated.',msg);
    }
    if (command === 'disappearing') {
      const map = { off: 0, '24h': 86400, '7d': 604800, '90d': 7776000 };
      const duration = map[args[0]];
      if (duration === undefined) return reply(sock,jid,'Usage: .disappearing off/24h/7d/90d',msg);
      await sock.sendMessage(jid,{ disappearingMessagesInChat: duration || false });
      return reply(sock,jid,'Disappearing setting updated.',msg);
    }
    if (['antilink','welcome','goodbye'].includes(command)) {
      const val = (args[0] || '').toLowerCase();
      if (!['on','off'].includes(val)) return reply(sock,jid,`Usage: .${command} on/off`,msg);
      state[command] = val === 'on'; saveSettings();
      return reply(sock,jid,`${command}: ${val}`,msg);
    }
    if (command === 'warn' || command === 'resetwarn') {
      const mentioned = getMentioned(msg)[0] || quotedParticipant(msg);
      if (!mentioned) return reply(sock,jid,'Mention or reply to a member.',msg);
      const key = `${jid}:${mentioned}`;
      if (command === 'resetwarn') state.groupWarnings.delete(key);
      else state.groupWarnings.set(key,(state.groupWarnings.get(key)||0)+1);
      return reply(sock,jid,`${command === 'warn' ? 'Warnings' : 'Warnings reset'}: ${state.groupWarnings.get(key)||0}`,msg);
    }
  }

  if (command === 'calc') {
    const expression = args.join(' ');
    if (!/^[\d\s()+\-*/%.]+$/.test(expression) || !expression) return reply(sock,jid,'Use simple arithmetic only. Example: .calc (12+5)*2',msg);
    try {
      const result = Function(`"use strict"; return (${expression})`)();
      if (!Number.isFinite(result)) throw new Error('Invalid result');
      return reply(sock,jid,`🧮 ${result}`,msg);
    } catch { return reply(sock,jid,'Invalid calculation.',msg); }
  }
  if (command === 'coinflip') return reply(sock,jid,Math.random()<0.5?'🪙 Heads':'🪙 Tails',msg);
  if (command === 'dice') return reply(sock,jid,`🎲 ${1+Math.floor(Math.random()*6)}`,msg);
  if (command === '8ball') return reply(sock,jid,['Yes','No','Maybe','Ask again later','Probably'][Math.floor(Math.random()*5)],msg);
  if (command === 'joke') return reply(sock,jid,'Why did the developer go broke? Because they used up all their cache. 😄',msg);
  if (command === 'compliment') return reply(sock,jid,'You bring a positive energy to the people around you. ✨',msg);
  if (command === 'motivate') return reply(sock,jid,'Small consistent steps can lead to meaningful progress. Keep learning! 💪',msg);
  if (command === 'goodnight') return reply(sock,jid,'Good night! Rest well and take care. 🌙',msg);
  if (command === 'truth') return reply(sock,jid,'What is one skill you would love to learn?',msg);
  if (command === 'dare') return reply(sock,jid,'Share one kind message with someone today.',msg);
  if (command === 'riddle') return reply(sock,jid,'What has keys but cannot open locks? A piano. 🎹',msg);
  if (command === 'shayari') return reply(sock,jid,'ہر نیا دن ایک نیا موقع ہے، امید کا چراغ روشن رکھو۔',msg);
  if (command === 'define') return reply(sock,jid,'Dictionary lookup integration is not configured yet.',msg);

  const notReady = new Set([
    'mp3','mp4','play','song','tt','ig','fb','x','yts','status','dp','sticker','toimg','tourl','tovn',
    'tomp3','qr','readqr','translate','weather','shorturl','ssweb','nobg','remini','upscale','emojimix',
    'toanime','tiktokstalk','igstalk','ghstalk','sp','tginfo','ff','vv','qc','afk','getpp','lyrics',
    'currency','gitdl','arc','follow','unfollow','trivia','roast','ship','anime','waifu','neko','animeinfo',
    'antidelete','antibot','antihijack','antibadword','broadcast','premium','delprem','addowner','delowner',
    'block','unblock','blocklist','catfact','dog','ghibli','tts','logo','thumbnail','channelreact','approveall',
    'declineall','demoteall','kickall','setpp','delete'
  ]);
  if (notReady.has(command)) return reply(sock,jid,`⚙️ .${command} is listed but its external integration is not configured in this starter build. It needs a dedicated API or additional module.`,msg);
  return reply(sock,jid,`Unknown command: ${command}\nType ${state.prefix}menu`,msg);
}

async function startBot() {
  ensureDirs();
  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const sock = makeWASocket({
    auth: authState,
    logger,
    browser: Browsers.ubuntu(BOT_NAME),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false
  });
  state.sock = sock;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'open') {
      state.connected = true;
      state.reconnecting = false;
      logger.info('WhatsApp connected successfully.');
      console.log('\n======================================');
      console.log(`✅ ${BOT_NAME} CONNECTED`);
      console.log('======================================\n');
    }
    if (connection === 'close') {
      state.connected = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      logger.warn({ code }, 'WhatsApp connection closed');
      if (code !== DisconnectReason.loggedOut && !state.reconnecting) {
        state.reconnecting = true;
        stats.reconnects++;
        setTimeout(() => startBot().catch(err => {
          stats.errors++; logger.error({ err: safeError(err) }, 'Reconnect failed');
          state.reconnecting = false;
        }), 3000);
      } else if (code === DisconnectReason.loggedOut) {
        logger.error('WhatsApp logged out. Remove auth data and pair again.');
      }
    }
  });

  // Pairing is deliberately requested from the server console logs, never from chat.
  if (!authState.creds.registered && PAIRING_NUMBER) {
    try {
      const code = await sock.requestPairingCode(PAIRING_NUMBER);
      console.log('\n╔══════════════════════════════════════╗');
      console.log(`║  ${BOT_NAME} PAIRING CODE: ${code}  ║`);
      console.log('╚══════════════════════════════════════╝');
      console.log('WhatsApp > Linked devices > Link with phone number.\n');
    } catch (err) {
      stats.errors++;
      logger.error({ err: safeError(err) }, 'Pairing code request failed');
      console.error('Pairing code request failed. Check PAIRING_NUMBER and try again.');
    }
  } else if (!authState.creds.registered) {
    console.log('Set PAIRING_NUMBER in Railway Variables (country code + number, digits only).');
  }

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;
        stats.messages++;
        const jid = msg.key.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;
        if (state.autoread) await sock.readMessages([msg.key]).catch(()=>{});
        const body = textOf(msg).trim();
        if (!body.startsWith(state.prefix)) {
          if (state.antilink && isGroup(jid) && /(https?:\/\/|chat\.whatsapp\.com\/)/i.test(body)) {
            const metadata = await sock.groupMetadata(jid).catch(()=>null);
            const admins = metadata?.participants?.filter(p=>p.admin).map(p=>jidNormalizedUser(p.id)) || [];
            if (!admins.includes(senderJid(msg))) {
              const botJid = jidNormalizedUser(sock.user.id);
              if (admins.includes(botJid)) await sock.sendMessage(jid,{ delete: msg.key }).catch(()=>{});
            }
          }
          continue;
        }
        if (state.autotyping) {
          await sock.sendPresenceUpdate('composing', jid).catch(()=>{});
        }
        const raw = body.slice(state.prefix.length).trim();
        const [commandRaw, ...args] = raw.split(/\s+/);
        const command = (commandRaw || '').toLowerCase();
        if (!command) continue;
        stats.commands++;
        await handleCommand(sock, msg, command, args, body);
      } catch (err) {
        stats.errors++;
        logger.error({ err: safeError(err) }, 'Message handler error');
        const jid = msg.key?.remoteJid;
        if (jid) await sock.sendMessage(jid,{ text: `⚠️ ${safeError(err)}` }).catch(()=>{});
      }
    }
  });

  sock.ev.on('group-participants.update', async (event) => {
    try {
      if (!state.sock) return;
      if (event.action === 'add' && state.welcome) {
        const mentions = event.participants || [];
        await sock.sendMessage(event.id,{ text: `Welcome ${mentions.map(x=>'@'+x.split('@')[0]).join(' ')} 👋`, mentions });
      }
      if (event.action === 'remove' && state.goodbye) {
        const mentions = event.participants || [];
        await sock.sendMessage(event.id,{ text: `Goodbye ${mentions.map(x=>'@'+x.split('@')[0]).join(' ')}`, mentions });
      }
    } catch (e) { stats.errors++; logger.warn({ err: safeError(e) }, 'Group event error'); }
  });
}

const server = http.createServer((req,res) => {
  if (req.url === '/health' || req.url === '/') {
    const payload = {
      name: BOT_NAME, status: state.connected ? 'connected' : 'starting',
      uptimeSeconds: Math.floor((Date.now()-startedAt)/1000),
      commands: stats.commands, errors: stats.errors, reconnects: stats.reconnects,
      memoryMB: Math.round(process.memoryUsage().rss/1024/1024)
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(payload));
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});
server.listen(PORT, '0.0.0.0', () => logger.info(`Health server listening on ${PORT}`));

ensureDirs();
loadSettings();
startBot().catch(err => {
  stats.errors++;
  logger.error({ err: safeError(err) }, 'Fatal startup error');
  process.exitCode = 1;
});

process.on('unhandledRejection', err => {
  stats.errors++; logger.error({ err: safeError(err) }, 'Unhandled rejection');
});
process.on('uncaughtException', err => {
  stats.errors++; logger.fatal({ err: safeError(err) }, 'Uncaught exception');
  process.exit(1);
});
