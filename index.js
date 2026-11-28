import 'dotenv/config';
import http from 'node:http';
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
const DASH_USER = process.env.DASHBOARD_USER || 'aitmad';
const DASH_PASS = process.env.DASHBOARD_PASSWORD || '';
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });

function digits(v) { return String(v || '').replace(/\D/g, ''); }
function normalizePhone(v) {
  let n = digits(v);
  if (n.startsWith('0')) n = '92' + n.slice(1);
  return n;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);
}
function uptime() {
  let t = Math.floor((Date.now() - startedAt) / 1000);
  const d = Math.floor(t / 86400); t %= 86400;
  const h = Math.floor(t / 3600); t %= 3600;
  const m = Math.floor(t / 60); const s = t % 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}
function errText(e) { return String(e?.message || e || 'Unknown error').slice(0, 180); }

const startedAt = Date.now();
const stats = { commands: 0, errors: 0, reconnects: 0, messages: 0 };
const state = {
  sock: null, connected: false, connecting: false, reconnecting: false,
  pairingCode: '', pairingStatus: 'waiting', lastError: '',
  prefix: PREFIX_DEFAULT, mode: 'public', autoread: false,
  autotyping: false, antilink: false, welcome: false, goodbye: false
};

function dirs() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
function loadSettings() {
  try {
    const f = path.join(DATA_DIR, 'settings.json');
    if (fs.existsSync(f)) Object.assign(state, JSON.parse(fs.readFileSync(f, 'utf8')));
  } catch (e) { logger.warn({ error: errText(e) }, 'Settings load failed'); }
}
function saveSettings() {
  const keys = ['prefix','mode','autoread','autotyping','antilink','welcome','goodbye'];
  const obj = Object.fromEntries(keys.map(k => [k, state[k]]));
  fs.writeFileSync(path.join(DATA_DIR, 'settings.json'), JSON.stringify(obj, null, 2));
}
function isGroup(jid) { return String(jid || '').endsWith('@g.us'); }
function senderJid(msg) { return jidNormalizedUser(msg.key.participant || msg.key.remoteJid || ''); }
function isOwner(jid) {
  const n = digits(String(jid || '').split('@')[0].split(':')[0]);
  return Boolean(OWNER_NUMBER && n === OWNER_NUMBER);
}
function getText(msg) {
  const m = msg.message || {};
  return m.conversation || m.extendedTextMessage?.text ||
    m.imageMessage?.caption || m.videoMessage?.caption || '';
}
function mentions(msg) {
  return msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
}
function quotedParticipant(msg) {
  return msg.message?.extendedTextMessage?.contextInfo?.participant || null;
}
async function send(sock, jid, text, msg) {
  return sock.sendMessage(jid, { text }, msg ? { quoted: msg } : {});
}
function menu() {
  return `╭━━━〔 👑 *Aitmad* 〕━━━┈⊷
┃ 👤 *Owner:* ${OWNER_NAME}
┃ 🌍 *Mode:* ${state.mode.toUpperCase()} • ⚡ *Prefix:* ${state.prefix}
┃ ⏱️ *Uptime:* ${uptime()}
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
┃ *.listadmin* *.warn* *.resetwarn*
┃ *.groupinfo* *.revoke* *.open* *.close*
┃ *.disappearing*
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

External API commands from the full menu need their API integrations configured separately.`;
}
async function getGroupAdminContext(sock, msg) {
  const jid = msg.key.remoteJid;
  if (!isGroup(jid)) throw new Error('یہ کمانڈ صرف گروپ میں چلتی ہے۔');
  const metadata = await sock.groupMetadata(jid);
  const sender = senderJid(msg);
  const bot = jidNormalizedUser(sock.user.id);
  const admins = metadata.participants.filter(p => p.admin).map(p => jidNormalizedUser(p.id));
  if (!admins.includes(sender) && !isOwner(sender)) throw new Error('صرف Group Admin یا Owner یہ کمانڈ استعمال کر سکتا ہے۔');
  if (!admins.includes(bot)) throw new Error('Bot کو پہلے Group Admin بنائیں۔');
  return { jid, metadata, admins };
}
async function participantAction(sock, msg, action) {
  const { jid } = await getGroupAdminContext(sock, msg);
  const list = mentions(msg);
  const quoted = quotedParticipant(msg);
  const targets = list.length ? list : (quoted ? [quoted] : []);
  if (!targets.length) throw new Error('ممبر کو mention کریں یا اس کے message پر reply کریں۔');
  await sock.groupParticipantsUpdate(jid, targets, action);
  return `Done: ${action}`;
}

async function commandHandler(sock, msg, command, args) {
  const jid = msg.key.remoteJid;
  const owner = isOwner(senderJid(msg));
  if (state.mode === 'self' && !owner) return;

  if (['menu','help','newmenu','renewedhelp'].includes(command)) return send(sock,jid,menu(),msg);
  if (command === 'ping') return send(sock,jid,'Pong! 🏓',msg);
  if (command === 'alive') return send(sock,jid,`✅ ${BOT_NAME} online\nUptime: ${uptime()}`,msg);
  if (command === 'runtime') return send(sock,jid,uptime(),msg);
  if (command === 'owner') return send(sock,jid,`👑 ${OWNER_NAME}${OWNER_NUMBER ? '\nhttps://wa.me/'+OWNER_NUMBER : ''}`,msg);
  if (command === 'info') return send(sock,jid,`${BOT_NAME}\nBaileys WhatsApp client\nPrefix: ${state.prefix}\nMode: ${state.mode}`,msg);
  if (command === 'pair') return send(sock,jid,'Pairing code صرف محفوظ ویب ڈیش بورڈ پر دکھایا جاتا ہے۔ Railway Variables میں PAIRING_NUMBER چیک کریں۔',msg);
  if (command === 'health') return send(sock,jid,
    `Connected: ${state.connected}\nUptime: ${uptime()}\nCommands: ${stats.commands}\nMessages: ${stats.messages}\nErrors: ${stats.errors}\nReconnects: ${stats.reconnects}\nRAM: ${Math.round(process.memoryUsage().rss/1048576)} MB`,msg);

  const ownerCommands = ['public','self','mode','prefix','autoread','autotyping','setbio','restart'];
  if (ownerCommands.includes(command) && !owner) return send(sock,jid,'⛔ Owner-only command.',msg);
  if (command === 'public' || command === 'self') {
    state.mode = command; saveSettings(); return send(sock,jid,`Mode: ${state.mode}`,msg);
  }
  if (command === 'mode') {
    const v = (args[0] || '').toLowerCase();
    if (!['public','self'].includes(v)) return send(sock,jid,'Usage: .mode public/self',msg);
    state.mode = v; saveSettings(); return send(sock,jid,`Mode: ${v}`,msg);
  }
  if (command === 'prefix') {
    if (!args[0] || args[0].length > 3) return send(sock,jid,'Usage: .prefix !',msg);
    state.prefix = args[0]; saveSettings(); return send(sock,jid,`Prefix: ${state.prefix}`,msg);
  }
  if (['autoread','autotyping'].includes(command)) {
    const v = (args[0] || '').toLowerCase();
    if (!['on','off'].includes(v)) return send(sock,jid,`Usage: .${command} on/off`,msg);
    state[command] = v === 'on'; saveSettings(); return send(sock,jid,`${command}: ${v}`,msg);
  }
  if (command === 'setbio') {
    const bio = args.join(' ').slice(0,139);
    if (!bio) return send(sock,jid,'Usage: .setbio text',msg);
    await sock.updateProfileStatus(bio); return send(sock,jid,'Bio updated.',msg);
  }
  if (command === 'restart') {
    await send(sock,jid,'Restarting…',msg);
    setTimeout(() => process.exit(0), 500); return;
  }

  const groupCommands = ['add','kick','promote','demote','mute','unmute','tagall','hidetag','antilink','welcome','goodbye','setdesc','setname','linkgc','listadmin','warn','resetwarn','groupinfo','revoke','open','close','disappearing'];
  if (groupCommands.includes(command)) {
    const ctx = await getGroupAdminContext(sock,msg);
    if (['add','kick','promote','demote'].includes(command)) {
      const action = {add:'add',kick:'remove',promote:'promote',demote:'demote'}[command];
      return send(sock,jid,await participantAction(sock,msg,action),msg);
    }
    if (['mute','close'].includes(command)) {
      await sock.groupSettingUpdate(jid,'announcement'); return send(sock,jid,'Group closed for members.',msg);
    }
    if (['unmute','open'].includes(command)) {
      await sock.groupSettingUpdate(jid,'not_announcement'); return send(sock,jid,'Group opened.',msg);
    }
    if (['tagall','hidetag'].includes(command)) {
      const all = ctx.metadata.participants.map(p=>p.id);
      const text = args.join(' ') || 'Attention everyone';
      const prefixMentions = command === 'tagall' ? all.map(x=>'@'+x.split('@')[0]).join(' ')+'\n' : '';
      return sock.sendMessage(jid,{text:prefixMentions+text,mentions:all},{quoted:msg});
    }
    if (command === 'listadmin') return send(sock,jid,ctx.metadata.participants.filter(p=>p.admin).map(p=>'• @'+p.id.split('@')[0]).join('\n'),msg);
    if (command === 'groupinfo') return send(sock,jid,`Name: ${ctx.metadata.subject}\nMembers: ${ctx.metadata.participants.length}\nAdmins: ${ctx.admins.length}`,msg);
    if (command === 'linkgc') return send(sock,jid,'https://chat.whatsapp.com/'+await sock.groupInviteCode(jid),msg);
    if (command === 'revoke') { await sock.groupRevokeInvite(jid); return send(sock,jid,'Invite link reset.',msg); }
    if (command === 'setname') {
      const v=args.join(' ').slice(0,100); if(!v) return send(sock,jid,'Usage: .setname New name',msg);
      await sock.groupUpdateSubject(jid,v); return send(sock,jid,'Group name updated.',msg);
    }
    if (command === 'setdesc') {
      const v=args.join(' ').slice(0,500); if(!v) return send(sock,jid,'Usage: .setdesc description',msg);
      await sock.groupUpdateDescription(jid,v); return send(sock,jid,'Description updated.',msg);
    }
    if (['antilink','welcome','goodbye'].includes(command)) {
      const v=(args[0]||'').toLowerCase(); if(!['on','off'].includes(v)) return send(sock,jid,`Usage: .${command} on/off`,msg);
      state[command]=v==='on'; saveSettings(); return send(sock,jid,`${command}: ${v}`,msg);
    }
    if (command === 'disappearing') {
      const durations={off:0,'24h':86400,'7d':604800,'90d':7776000};
      if (!(args[0] in durations)) return send(sock,jid,'Usage: .disappearing off/24h/7d/90d',msg);
      await sock.sendMessage(jid,{disappearingMessagesInChat:durations[args[0]] || false});
      return send(sock,jid,'Disappearing setting updated.',msg);
    }
    if (command === 'warn' || command === 'resetwarn') return send(sock,jid,'Warning counter module will be added in the next feature build.',msg);
  }

  if (command === 'calc') {
    const expression=args.join(' ');
    if (!expression || !/^[\d\s()+\-*/%.]+$/.test(expression)) return send(sock,jid,'Usage: .calc (12+5)*2',msg);
    try {
      const result = Function('"use strict";return ('+expression+')')();
      if (!Number.isFinite(result)) throw new Error();
      return send(sock,jid,'🧮 '+result,msg);
    } catch { return send(sock,jid,'Invalid calculation.',msg); }
  }
  if (command === 'coinflip') return send(sock,jid,Math.random()<.5?'🪙 Heads':'🪙 Tails',msg);
  if (command === 'dice') return send(sock,jid,'🎲 '+(1+Math.floor(Math.random()*6)),msg);
  if (command === '8ball') return send(sock,jid,['Yes','No','Maybe','Ask again later'][Math.floor(Math.random()*4)],msg);
  const replies = {
    joke:'Why did the developer go broke? Because they used all their cache. 😄',
    truth:'What is one skill you would like to learn?',
    dare:'Send someone a kind message today.',
    riddle:'What has keys but cannot open locks? A piano. 🎹',
    compliment:'Your effort and curiosity can take you far. ✨',
    motivate:'Small consistent steps build great results. 💪',
    shayari:'ہر نیا دن ایک نیا موقع ہے، امید کا چراغ روشن رکھو۔',
    goodnight:'Good night! Rest well. 🌙'
  };
  if (replies[command]) return send(sock,jid,replies[command],msg);

  const integrationCommands = new Set([
    'mp3','mp4','play','song','tt','ig','fb','x','yts','status','dp','sticker','toimg','tourl',
    'tovn','tomp3','qr','readqr','translate','weather','define','shorturl','ssweb','nobg','remini',
    'upscale','emojimix','toanime','tiktokstalk','igstalk','ghstalk','sp','tginfo','ff','vv','qc',
    'afk','getpp','lyrics','currency','gitdl','arc','follow','unfollow','trivia','roast','ship',
    'anime','waifu','neko','animeinfo','antidelete','antibot','antihijack','antibadword','broadcast',
    'premium','delprem','addowner','delowner','block','unblock','blocklist','catfact','dog','ghibli',
    'tts','logo','thumbnail','channelreact','approveall','declineall','demoteall','kickall','setpp','delete'
  ]);
  if (integrationCommands.has(command)) return send(sock,jid,`⚙️ .${command} کے لیے الگ API یا اضافی ماڈیول درکار ہے؛ یہ فیچر ابھی فعال نہیں۔`,msg);
  return send(sock,jid,`Unknown command. Type ${state.prefix}menu`,msg);
}

function dashboardAuth(req,res) {
  const header = req.headers.authorization || '';
  if (!DASH_PASS) {
    res.writeHead(503, {'content-type':'text/plain; charset=utf-8'});
    res.end('Dashboard locked: set DASHBOARD_PASSWORD in Railway Variables.');
    return false;
  }
  const [scheme, encoded] = header.split(' ');
  let decoded = '';
  try { decoded = scheme === 'Basic' ? Buffer.from(encoded || '', 'base64').toString() : ''; } catch {}
  const expected = `${DASH_USER}:${DASH_PASS}`;
  if (decoded !== expected) {
    res.writeHead(401, {'WWW-Authenticate':'Basic realm="Aitmad MD Bot Dashboard", charset="UTF-8"', 'content-type':'text/plain; charset=utf-8'});
    res.end('Login required.');
    return false;
  }
  return true;
}
function dashboardPage() {
  const code = state.pairingCode
    ? `<div class="code">${esc(state.pairingCode)}</div><p>WhatsApp → Linked devices → Link with phone number</p>`
    : `<div class="waiting">${esc(state.pairingStatus)}</div><p>اگر کوڈ نہ آئے تو Railway Variables میں PAIRING_NUMBER چیک کریں، پھر Redeploy کریں۔</p>`;
  const status = state.connected ? 'Connected' : (state.pairingCode ? 'Waiting for phone link' : 'Starting');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="8"><title>${BOT_NAME}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#07111f;color:#eaf2ff;font-family:Arial,sans-serif;display:grid;place-items:center;min-height:100vh;padding:20px}.card{width:min(560px,100%);background:#101f33;border:1px solid #263d5a;border-radius:22px;padding:26px;box-shadow:0 20px 70px #0008}h1{margin:0 0 8px;font-size:26px}.muted{color:#9db0c9}.status{display:inline-block;margin:14px 0;padding:8px 13px;border-radius:99px;background:#163d34;color:#7af0c1}.code{font-size:clamp(34px,9vw,54px);font-weight:800;letter-spacing:5px;text-align:center;padding:25px 8px;margin:18px 0;background:#07111f;border:1px dashed #52749b;border-radius:14px;color:#8dc5ff}.waiting{padding:24px;text-align:center;font-size:23px;background:#07111f;border-radius:14px;margin:18px 0}.row{display:flex;justify-content:space-between;border-top:1px solid #263d5a;padding:12px 0;color:#b9c9dd}.warn{font-size:13px;color:#f5c77a;line-height:1.5;margin-top:18px}button{background:#2374d8;color:white;border:0;border-radius:10px;padding:11px 15px;font-weight:bold}
  </style></head><body><main class="card"><h1>👑 Aitmad MD Bot</h1><div class="muted">Private pairing dashboard</div><div class="status">${esc(status)}</div>${code}<div class="row"><span>Uptime</span><b>${uptime()}</b></div><div class="row"><span>Commands</span><b>${stats.commands}</b></div><div class="row"><span>Errors</span><b>${stats.errors}</b></div><div class="row"><span>Reconnects</span><b>${stats.reconnects}</b></div><div class="warn">Security: Never share this page login or pairing code. The pairing code is shown only on this password-protected page, not in the URL or chat. This page refreshes automatically.</div></main></body></html>`;
}

const server = http.createServer((req,res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    const body = {name:BOT_NAME,status:state.connected?'connected':'starting',uptimeSeconds:Math.floor((Date.now()-startedAt)/1000),commands:stats.commands,errors:stats.errors,reconnects:stats.reconnects};
    res.writeHead(200,{'content-type':'application/json'}); return res.end(JSON.stringify(body));
  }
  if (req.url === '/' || req.url === '/dashboard') {
    if (!dashboardAuth(req,res)) return;
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store, private, max-age=0','pragma':'no-cache','x-content-type-options':'nosniff'});
    return res.end(dashboardPage());
  }
  res.writeHead(404,{'content-type':'text/plain'}); res.end('Not found');
});
server.listen(PORT,'0.0.0.0',()=>logger.info(`Private dashboard server listening on port ${PORT}`));

let reconnectTimer = null;
async function startBot() {
  if (state.connecting) return;
  state.connecting = true;
  dirs();
  const {state:authState,saveCreds} = await useMultiFileAuthState(AUTH_DIR);
  const sock = makeWASocket({
    auth:authState,logger,browser:Browsers.ubuntu(BOT_NAME),
    printQRInTerminal:false,markOnlineOnConnect:false,syncFullHistory:false
  });
  state.sock = sock;
  sock.ev.on('creds.update',saveCreds);

  sock.ev.on('connection.update',async update=>{
    const {connection,lastDisconnect}=update;
    if(connection==='open'){
      state.connected=true; state.connecting=false; state.reconnecting=false;
      state.pairingStatus='WhatsApp connected';
      state.pairingCode='';
      logger.info('WhatsApp connected.');
      console.log('Aitmad MD Bot connected. Pairing code is not printed to logs.');
    }
    if(connection==='close'){
      state.connected=false; state.connecting=false;
      const code=lastDisconnect?.error?.output?.statusCode;
      logger.warn({statusCode:code},'WhatsApp connection closed');
      if(code!==DisconnectReason.loggedOut && !state.reconnecting){
        state.reconnecting=true; stats.reconnects++;
        clearTimeout(reconnectTimer);
        reconnectTimer=setTimeout(()=>startBot().catch(e=>{
          stats.errors++;state.reconnecting=false;state.lastError=errText(e);
          logger.error({error:errText(e)},'Reconnect failed');
        }),4000);
      } else if(code===DisconnectReason.loggedOut) {
        state.pairingStatus='Logged out: clear saved auth and pair again';
        logger.error('WhatsApp logged out.');
      }
    }
  });

  if(!authState.creds.registered){
    if(!PAIRING_NUMBER){
      state.pairingStatus='Missing PAIRING_NUMBER variable';
      logger.error('Set PAIRING_NUMBER in Railway Variables.');
    } else {
      try {
        state.pairingStatus='Requesting pairing code…';
        const code=await sock.requestPairingCode(PAIRING_NUMBER);
        state.pairingCode=code;
        state.pairingStatus='Pairing code ready';
        logger.info('Pairing code generated; open the password-protected dashboard to view it.');
      } catch(e) {
        stats.errors++;state.pairingStatus='Pairing code request failed';state.lastError=errText(e);
        logger.error({error:errText(e)},'Pairing code request failed');
      }
    }
  } else {
    state.pairingStatus='Saved session found; connecting…';
  }

  sock.ev.on('messages.upsert',async ({messages,type})=>{
    if(type!=='notify') return;
    for(const msg of messages){
      try{
        if(!msg.message || msg.key.fromMe) continue;
        stats.messages++;
        const jid=msg.key.remoteJid;
        if(!jid || jid==='status@broadcast') continue;
        if(state.autoread) await sock.readMessages([msg.key]).catch(()=>{});
        const body=getText(msg).trim();
        if(!body.startsWith(state.prefix)){
          if(state.antilink && isGroup(jid) && /(https?:\/\/|chat\.whatsapp\.com\/)/i.test(body)){
            const meta=await sock.groupMetadata(jid).catch(()=>null);
            const admins=meta?.participants?.filter(p=>p.admin).map(p=>jidNormalizedUser(p.id))||[];
            if(!admins.includes(senderJid(msg)) && admins.includes(jidNormalizedUser(sock.user.id))){
              await sock.sendMessage(jid,{delete:msg.key}).catch(()=>{});
            }
          }
          continue;
        }
        if(state.autotyping) await sock.sendPresenceUpdate('composing',jid).catch(()=>{});
        const [raw,...args]=body.slice(state.prefix.length).trim().split(/\s+/);
        if(!raw) continue;
        stats.commands++;
        await commandHandler(sock,msg,raw.toLowerCase(),args);
      }catch(e){
        stats.errors++;logger.error({error:errText(e)},'Message handler failed');
        if(msg.key?.remoteJid) await send(sock,msg.key.remoteJid,'⚠️ '+errText(e)).catch(()=>{});
      }
    }
  });

  sock.ev.on('group-participants.update',async event=>{
    try{
      if(event.action==='add' && state.welcome){
        const ps=event.participants||[];
        await sock.sendMessage(event.id,{text:'Welcome '+ps.map(x=>'@'+x.split('@')[0]).join(' '),mentions:ps});
      }
      if(event.action==='remove' && state.goodbye){
        const ps=event.participants||[];
        await sock.sendMessage(event.id,{text:'Goodbye '+ps.map(x=>'@'+x.split('@')[0]).join(' '),mentions:ps});
      }
    }catch(e){stats.errors++;logger.warn({error:errText(e)},'Group event error');}
  });
  state.connecting=false;
}

dirs(); loadSettings();
if(!DASH_PASS) logger.warn('Dashboard disabled until DASHBOARD_PASSWORD is set.');
startBot().catch(e=>{stats.errors++;logger.fatal({error:errText(e)},'Startup failed');process.exit(1);});
process.on('unhandledRejection',e=>{stats.errors++;logger.error({error:errText(e)},'Unhandled rejection');});
process.on('uncaughtException',e=>{stats.errors++;logger.fatal({error:errText(e)},'Uncaught exception');process.exit(1);});
