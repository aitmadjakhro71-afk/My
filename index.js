import 'dotenv/config';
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

// Pakistan number format: country code + number, digits only.
const OWNER_NUMBER = digits(process.env.OWNER_NUMBER || '923213512243');
const PAIRING_NUMBER = digits(process.env.PAIRING_NUMBER || '923213512243');

const PREFIX_DEFAULT = process.env.PREFIX || '.';
const AUTH_DIR = process.env.AUTH_DIR || './auth_info';
const DATA_DIR = process.env.DATA_DIR || './data';
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const logger = pino({ level: LOG_LEVEL });

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function formatUptime(totalSeconds) {
  let s = Math.floor(totalSeconds);
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

function errorText(error) {
  return String(error?.message || error || 'Unknown error').slice(0, 200);
}

const startedAt = Date.now();
const stats = { commands: 0, errors: 0, reconnects: 0, messages: 0 };

const settings = {
  prefix: PREFIX_DEFAULT,
  mode: 'public',
  autoread: false,
  autotyping: false,
  antilink: false,
  welcome: false,
  goodbye: false
};

let sock = null;
let isConnected = false;
let isStarting = false;
let reconnectTimer = null;
let pairingRequested = false;
let lastConnectionNotice = '';

function ensureFolders() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadSettings() {
  try {
    const file = path.join(DATA_DIR, 'settings.json');
    if (fs.existsSync(file)) {
      Object.assign(settings, JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  } catch (error) {
    logger.warn({ error: errorText(error) }, 'Could not load settings');
  }
}

function saveSettings() {
  fs.writeFileSync(
    path.join(DATA_DIR, 'settings.json'),
    JSON.stringify(settings, null, 2)
  );
}

function isGroup(jid) {
  return String(jid || '').endsWith('@g.us');
}

function senderJid(message) {
  return jidNormalizedUser(
    message.key.participant || message.key.remoteJid || ''
  );
}

function isOwner(jid) {
  const number = digits(String(jid || '').split('@')[0].split(':')[0]);
  return Boolean(OWNER_NUMBER && number === OWNER_NUMBER);
}

function getMessageText(message) {
  const content = message.message || {};
  return content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    '';
}

function getMentions(message) {
  return message.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
}

function getQuotedParticipant(message) {
  return message.message?.extendedTextMessage?.contextInfo?.participant || null;
}

async function notifyOwner(text) {
  if (!sock || !OWNER_NUMBER) return;
  const ownerJid = `${OWNER_NUMBER}@s.whatsapp.net`;
  try {
    await sock.sendMessage(ownerJid, { text });
  } catch (error) {
    logger.warn({ error: errorText(error) }, 'Could not send owner connection notification');
  }
}

async function sendReply(chatJid, text, quotedMessage = null) {
  if (!sock) return;
  return sock.sendMessage(
    chatJid,
    { text },
    quotedMessage ? { quoted: quotedMessage } : {}
  );
}

function menuText() {
  return `╭━━━〔 👑 *Aitmad* 〕━━━┈⊷
┃ 👤 *Owner:* ${OWNER_NAME}
┃ 🌍 *Mode:* ${settings.mode.toUpperCase()} • ⚡ *Prefix:* ${settings.prefix}
┃ ⏱️ *Uptime:* ${formatUptime((Date.now() - startedAt) / 1000)}
┃ 🔗 *Channel:* https://whatsapp.com/channel/0029Vb9IEavFi8xUGtXO5K2p
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ CORE 〕━━━┈⊷
┃ *.menu* *.ping* *.alive* *.owner*
┃ *.runtime* *.info* *.pair* *.health*
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ GROUP ADMIN 〕━━━┈⊷
┃ *.add* *.kick* *.promote* *.demote*
┃ *.mute* *.unmute* *.tagall* *.hidetag*
┃ *.antilink* *.welcome* *.goodbye*
┃ *.setdesc* *.setname* *.linkgc*
┃ *.listadmin* *.groupinfo* *.revoke*
┃ *.open* *.close* *.disappearing*
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ OWNER 〕━━━┈⊷
┃ *.public* *.self* *.mode* *.prefix*
┃ *.autoread* *.autotyping* *.setbio* *.restart*
╰━━━━━━━━━━━━━━━━━━┈⊷

╭━━━〔 ◆ TOOLS & FUN 〕━━━┈⊷
┃ *.calc* *.coinflip* *.dice* *.8ball*
┃ *.joke* *.truth* *.dare* *.riddle*
┃ *.compliment* *.motivate* *.shayari*
┃ *.goodnight*
╰━━━━━━━━━━━━━━━━━━┈⊷

_— 𝐀𝐢𝐭𝐦𝐚𝐝 • Made by 𝐀𝐢𝐭𝐦𝐚𝐝_

Other downloader, AI, media and external API commands require their integrations to be configured.`;
}

async function groupAdminContext(message) {
  const chatJid = message.key.remoteJid;
  if (!isGroup(chatJid)) throw new Error('یہ کمانڈ صرف گروپ میں چلتی ہے۔');

  const metadata = await sock.groupMetadata(chatJid);
  const sender = senderJid(message);
  const botJid = jidNormalizedUser(sock.user.id);
  const admins = metadata.participants
    .filter(participant => participant.admin)
    .map(participant => jidNormalizedUser(participant.id));

  if (!admins.includes(sender) && !isOwner(sender)) {
    throw new Error('صرف Group Admin یا Owner یہ کمانڈ استعمال کر سکتا ہے۔');
  }
  if (!admins.includes(botJid)) {
    throw new Error('Bot کو پہلے Group Admin بنائیں۔');
  }

  return { chatJid, metadata, admins };
}

async function updateGroupParticipants(message, action) {
  const { chatJid } = await groupAdminContext(message);
  const mentioned = getMentions(message);
  const quoted = getQuotedParticipant(message);
  const targets = mentioned.length ? mentioned : (quoted ? [quoted] : []);

  if (!targets.length) {
    throw new Error('ممبر کو mention کریں یا اس کے message پر reply کریں۔');
  }

  await sock.groupParticipantsUpdate(chatJid, targets, action);
  return `Done: ${action}`;
}

async function handleCommand(message, command, args) {
  const chatJid = message.key.remoteJid;
  const owner = isOwner(senderJid(message));

  if (settings.mode === 'self' && !owner) return;

  if (['menu', 'help', 'newmenu', 'renewedhelp'].includes(command)) {
    return sendReply(chatJid, menuText(), message);
  }
  if (command === 'ping') return sendReply(chatJid, 'Pong! 🏓', message);
  if (command === 'alive') {
    return sendReply(chatJid, `✅ ${BOT_NAME} is online.\nUptime: ${formatUptime((Date.now() - startedAt) / 1000)}`, message);
  }
  if (command === 'runtime') {
    return sendReply(chatJid, formatUptime((Date.now() - startedAt) / 1000), message);
  }
  if (command === 'owner') {
    return sendReply(chatJid, `👑 ${OWNER_NAME}\nhttps://wa.me/${OWNER_NUMBER}`, message);
  }
  if (command === 'info') {
    return sendReply(chatJid, `${BOT_NAME}\nPrefix: ${settings.prefix}\nMode: ${settings.mode}\nLibrary: Baileys`, message);
  }
  if (command === 'health') {
    return sendReply(chatJid,
      `╭─〔 HEALTH 〕
┃ Connected: ${isConnected}
┃ Uptime: ${formatUptime((Date.now() - startedAt) / 1000)}
┃ Commands: ${stats.commands}
┃ Messages: ${stats.messages}
┃ Errors: ${stats.errors}
┃ Reconnects: ${stats.reconnects}
┃ RAM: ${Math.round(process.memoryUsage().rss / 1048576)} MB
╰────────`, message);
  }
  if (command === 'pair') {
    return sendReply(chatJid, 'Pairing code Railway Console → Deploy Logs میں آتا ہے۔', message);
  }

  const ownerOnly = [
    'public', 'self', 'mode', 'prefix', 'autoread',
    'autotyping', 'setbio', 'restart'
  ];
  if (ownerOnly.includes(command) && !owner) {
    return sendReply(chatJid, '⛔ یہ Owner-only command ہے۔', message);
  }

  if (command === 'public' || command === 'self') {
    settings.mode = command;
    saveSettings();
    return sendReply(chatJid, `Mode: ${settings.mode}`, message);
  }
  if (command === 'mode') {
    const value = (args[0] || '').toLowerCase();
    if (!['public', 'self'].includes(value)) {
      return sendReply(chatJid, 'Usage: .mode public/self', message);
    }
    settings.mode = value;
    saveSettings();
    return sendReply(chatJid, `Mode: ${value}`, message);
  }
  if (command === 'prefix') {
    if (!args[0] || args[0].length > 3) {
      return sendReply(chatJid, 'Usage: .prefix !', message);
    }
    settings.prefix = args[0];
    saveSettings();
    return sendReply(chatJid, `Prefix changed to ${settings.prefix}`, message);
  }
  if (['autoread', 'autotyping'].includes(command)) {
    const value = (args[0] || '').toLowerCase();
    if (!['on', 'off'].includes(value)) {
      return sendReply(chatJid, `Usage: .${command} on/off`, message);
    }
    settings[command] = value === 'on';
    saveSettings();
    return sendReply(chatJid, `${command}: ${value}`, message);
  }
  if (command === 'setbio') {
    const bio = args.join(' ').slice(0, 139);
    if (!bio) return sendReply(chatJid, 'Usage: .setbio your bio', message);
    await sock.updateProfileStatus(bio);
    return sendReply(chatJid, 'Bio updated.', message);
  }
  if (command === 'restart') {
    await sendReply(chatJid, 'Restarting bot service…', message);
    setTimeout(() => process.exit(0), 500);
    return;
  }

  const groupCommands = [
    'add', 'kick', 'promote', 'demote', 'mute', 'unmute',
    'tagall', 'hidetag', 'antilink', 'welcome', 'goodbye',
    'setdesc', 'setname', 'linkgc', 'listadmin',
    'groupinfo', 'revoke', 'open', 'close', 'disappearing'
  ];

  if (groupCommands.includes(command)) {
    const context = await groupAdminContext(message);

    if (['add', 'kick', 'promote', 'demote'].includes(command)) {
      const action = {
        add: 'add', kick: 'remove', promote: 'promote', demote: 'demote'
      }[command];
      return sendReply(chatJid, await updateGroupParticipants(message, action), message);
    }

    if (['mute', 'close'].includes(command)) {
      await sock.groupSettingUpdate(chatJid, 'announcement');
      return sendReply(chatJid, 'Group is now admin-only.', message);
    }
    if (['unmute', 'open'].includes(command)) {
      await sock.groupSettingUpdate(chatJid, 'not_announcement');
      return sendReply(chatJid, 'Group is open to members.', message);
    }
    if (command === 'tagall' || command === 'hidetag') {
      const all = context.metadata.participants.map(p => p.id);
      const note = args.join(' ') || 'Attention everyone';
      const tags = command === 'tagall'
        ? all.map(id => '@' + id.split('@')[0]).join(' ') + '\n'
        : '';
      return sock.sendMessage(
        chatJid,
        { text: tags + note, mentions: all },
        { quoted: message }
      );
    }
    if (command === 'listadmin') {
      const list = context.metadata.participants
        .filter(p => p.admin)
        .map(p => '• @' + p.id.split('@')[0])
        .join('\n') || 'No admins found';
      return sendReply(chatJid, list, message);
    }
    if (command === 'groupinfo') {
      return sendReply(chatJid,
        `Name: ${context.metadata.subject}\nMembers: ${context.metadata.participants.length}\nAdmins: ${context.admins.length}`,
        message);
    }
    if (command === 'linkgc') {
      return sendReply(chatJid, `https://chat.whatsapp.com/${await sock.groupInviteCode(chatJid)}`, message);
    }
    if (command === 'revoke') {
      await sock.groupRevokeInvite(chatJid);
      return sendReply(chatJid, 'Group invite link reset.', message);
    }
    if (command === 'setname') {
      const value = args.join(' ').slice(0, 100);
      if (!value) return sendReply(chatJid, 'Usage: .setname New name', message);
      await sock.groupUpdateSubject(chatJid, value);
      return sendReply(chatJid, 'Group name updated.', message);
    }
    if (command === 'setdesc') {
      const value = args.join(' ').slice(0, 500);
      if (!value) return sendReply(chatJid, 'Usage: .setdesc description', message);
      await sock.groupUpdateDescription(chatJid, value);
      return sendReply(chatJid, 'Group description updated.', message);
    }
    if (['antilink', 'welcome', 'goodbye'].includes(command)) {
      const value = (args[0] || '').toLowerCase();
      if (!['on', 'off'].includes(value)) {
        return sendReply(chatJid, `Usage: .${command} on/off`, message);
      }
      settings[command] = value === 'on';
      saveSettings();
      return sendReply(chatJid, `${command}: ${value}`, message);
    }
    if (command === 'disappearing') {
      const values = { off: 0, '24h': 86400, '7d': 604800, '90d': 7776000 };
      if (!(args[0] in values)) {
        return sendReply(chatJid, 'Usage: .disappearing off/24h/7d/90d', message);
      }
      await sock.sendMessage(chatJid, {
        disappearingMessagesInChat: values[args[0]] || false
      });
      return sendReply(chatJid, 'Disappearing setting updated.', message);
    }
  }

  if (command === 'calc') {
    const expression = args.join(' ');
    if (!expression || !/^[\d\s()+\-*/%.]+$/.test(expression)) {
      return sendReply(chatJid, 'Usage: .calc (12+5)*2', message);
    }
    try {
      const result = Function(`"use strict"; return (${expression})`)();
      if (!Number.isFinite(result)) throw new Error('Invalid result');
      return sendReply(chatJid, `🧮 ${result}`, message);
    } catch {
      return sendReply(chatJid, 'Invalid calculation.', message);
    }
  }

  if (command === 'coinflip') {
    return sendReply(chatJid, Math.random() < 0.5 ? '🪙 Heads' : '🪙 Tails', message);
  }
  if (command === 'dice') {
    return sendReply(chatJid, `🎲 ${1 + Math.floor(Math.random() * 6)}`, message);
  }
  if (command === '8ball') {
    const answers = ['Yes', 'No', 'Maybe', 'Ask again later', 'Probably'];
    return sendReply(chatJid, answers[Math.floor(Math.random() * answers.length)], message);
  }

  const simpleReplies = {
    joke: 'Why did the developer go broke? Because they used up all their cache. 😄',
    truth: 'What is one skill you would love to learn?',
    dare: 'Send someone a kind message today.',
    riddle: 'What has keys but cannot open locks? A piano. 🎹',
    compliment: 'Your curiosity and effort can take you far. ✨',
    motivate: 'Small consistent steps build great results. 💪',
    shayari: 'ہر نیا دن ایک نیا موقع ہے، امید کا چراغ روشن رکھو۔',
    goodnight: 'Good night! Rest well. 🌙'
  };
  if (simpleReplies[command]) {
    return sendReply(chatJid, simpleReplies[command], message);
  }

  const notIntegrated = new Set([
    'mp3','mp4','play','song','tt','ig','fb','x','yts','status','dp',
    'sticker','toimg','tourl','tovn','tomp3','qr','readqr','translate',
    'weather','define','shorturl','ssweb','nobg','remini','upscale',
    'emojimix','toanime','tiktokstalk','igstalk','ghstalk','sp','tginfo',
    'ff','vv','qc','afk','getpp','lyrics','currency','gitdl','arc',
    'follow','unfollow','trivia','roast','ship','anime','waifu','neko',
    'animeinfo','antidelete','antibot','antihijack','antibadword',
    'broadcast','premium','delprem','addowner','delowner','block',
    'unblock','blocklist','catfact','dog','ghibli','tts','logo',
    'thumbnail','channelreact','approveall','declineall','demoteall',
    'kickall','setpp','delete'
  ]);

  if (notIntegrated.has(command)) {
    return sendReply(
      chatJid,
      `⚙️ .${command} کے لیے الگ API یا اضافی ماڈیول درکار ہے۔ یہ فیچر ابھی اس build میں فعال نہیں۔`,
      message
    );
  }

  return sendReply(chatJid, `Unknown command. Type ${settings.prefix}menu`, message);
}

async function startBot() {
  if (isStarting) return;
  isStarting = true;
  ensureFolders();

  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  sock = makeWASocket({
    auth: authState,
    logger,
    browser: Browsers.ubuntu(BOT_NAME),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async update => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      isConnected = true;
      isStarting = false;
      lastConnectionNotice = 'connected';
      logger.info('WhatsApp connection opened successfully.');
      console.log('\n========================================');
      console.log('✅ AITMAD MD BOT CONNECTED SUCCESSFULLY');
      console.log('========================================\n');
      await notifyOwner(
        `✅ *${BOT_NAME} Successfully Connected!*\n\n👑 Owner: ${OWNER_NAME}\n⏱️ Uptime: ${formatUptime((Date.now() - startedAt) / 1000)}\n\nBot is online and ready.`
      );
    }

    if (connection === 'close') {
      isConnected = false;
      isStarting = false;

      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;

      logger.warn({ statusCode, loggedOut }, 'WhatsApp connection closed');

      if (loggedOut) {
        console.log('\n❌ WHATSAPP SESSION LOGGED OUT');
        await notifyOwner(
          `⚠️ *${BOT_NAME} Logged Out*\nWhatsApp session has been logged out. Pair the number again from Railway Console Logs.`
        );
        return;
      }

      if (lastConnectionNotice !== 'disconnected') {
        lastConnectionNotice = 'disconnected';
        await notifyOwner(
          `⚠️ *${BOT_NAME} Connection Interrupted*\nThe bot lost its connection and is trying to reconnect automatically.`
        );
      }

      if (!reconnectTimer) {
        stats.reconnects++;
        reconnectTimer = setTimeout(async () => {
          reconnectTimer = null;
          try {
            await startBot();
          } catch (error) {
            stats.errors++;
            logger.error({ error: errorText(error) }, 'Reconnect startup failed');
            isStarting = false;
          }
        }, 4000);
      }
    }
  });

  // Pairing code is printed in Railway Console Logs only.
  if (!authState.creds.registered && !pairingRequested) {
    pairingRequested = true;

    if (!PAIRING_NUMBER || PAIRING_NUMBER.length < 10) {
      logger.error('PAIRING_NUMBER is missing or invalid. Use country code + number, digits only.');
      console.error('❌ Set PAIRING_NUMBER in Railway Variables, for example 923213512243.');
    } else {
      try {
        const pairingCode = await sock.requestPairingCode(PAIRING_NUMBER);

        console.log('\n╔══════════════════════════════════════════╗');
        console.log(`║  ${BOT_NAME} - WHATSAPP PAIRING CODE`);
        console.log('║');
        console.log(`║  ${pairingCode}`);
        console.log('║');
        console.log('║  WhatsApp > Linked Devices > Link with phone number');
        console.log('╚══════════════════════════════════════════╝\n');
        logger.info('Pairing code printed in Railway Console Logs.');
      } catch (error) {
        stats.errors++;
        pairingRequested = false;
        logger.error({ error: errorText(error) }, 'Could not request pairing code');
        console.error('❌ Pairing code failed. Check number format and inspect the error above.');
      }
    }
  } else if (authState.creds.registered) {
    logger.info('Saved WhatsApp session found; reconnecting without a new pairing code.');
  }

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const message of messages) {
      try {
        if (!message.message || message.key.fromMe) continue;

        const chatJid = message.key.remoteJid;
        if (!chatJid || chatJid === 'status@broadcast') continue;

        stats.messages++;

        if (settings.autoread) {
          await sock.readMessages([message.key]).catch(() => {});
        }

        const body = getMessageText(message).trim();

        if (!body.startsWith(settings.prefix)) {
          if (
            settings.antilink &&
            isGroup(chatJid) &&
            /(https?:\/\/|chat\.whatsapp\.com\/)/i.test(body)
          ) {
            const metadata = await sock.groupMetadata(chatJid).catch(() => null);
            const admins = metadata?.participants
              ?.filter(p => p.admin)
              .map(p => jidNormalizedUser(p.id)) || [];

            if (
              !admins.includes(senderJid(message)) &&
              admins.includes(jidNormalizedUser(sock.user.id))
            ) {
              await sock.sendMessage(chatJid, { delete: message.key }).catch(() => {});
            }
          }
          continue;
        }

        if (settings.autotyping) {
          await sock.sendPresenceUpdate('composing', chatJid).catch(() => {});
        }

        const commandLine = body.slice(settings.prefix.length).trim();
        const [rawCommand, ...args] = commandLine.split(/\s+/);
        if (!rawCommand) continue;

        stats.commands++;
        await handleCommand(message, rawCommand.toLowerCase(), args);
      } catch (error) {
        stats.errors++;
        logger.error({ error: errorText(error) }, 'Message handler error');
        if (message.key?.remoteJid) {
          await sendReply(message.key.remoteJid, `⚠️ ${errorText(error)}`).catch(() => {});
        }
      }
    }
  });

  sock.ev.on('group-participants.update', async event => {
    try {
      if (event.action === 'add' && settings.welcome) {
        const people = event.participants || [];
        await sock.sendMessage(event.id, {
          text: `Welcome ${people.map(id => '@' + id.split('@')[0]).join(' ')} 👋`,
          mentions: people
        });
      }
      if (event.action === 'remove' && settings.goodbye) {
        const people = event.participants || [];
        await sock.sendMessage(event.id, {
          text: `Goodbye ${people.map(id => '@' + id.split('@')[0]).join(' ')}`,
          mentions: people
        });
      }
    } catch (error) {
      stats.errors++;
      logger.warn({ error: errorText(error) }, 'Group participant event failed');
    }
  });

  isStarting = false;
}

ensureFolders();
loadSettings();

startBot().catch(error => {
  stats.errors++;
  isStarting = false;
  logger.fatal({ error: errorText(error) }, 'Fatal startup error');
  process.exit(1);
});

process.on('unhandledRejection', error => {
  stats.errors++;
  logger.error({ error: errorText(error) }, 'Unhandled promise rejection');
});

process.on('uncaughtException', error => {
  stats.errors++;
  logger.fatal({ error: errorText(error) }, 'Uncaught exception');
  process.exit(1);
});
