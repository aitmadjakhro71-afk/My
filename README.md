# Aitmad MD Bot — Console Pairing Edition

This version has **no dashboard, no website, and no dashboard password**.

## Railway setup
1. Upload all files from this ZIP to the root of your GitHub repository.
2. Deploy the repository to Railway.
3. Add a Railway Volume mounted at `/data` so the WhatsApp session survives restarts.
4. Add these Railway Variables:
   - `OWNER_NAME` = `Aitmad`
   - `OWNER_NUMBER` = `923213512243`
   - `PAIRING_NUMBER` = `923213512243`
   - `PREFIX` = `.`
   - `AUTH_DIR` = `/data/auth_info`
   - `DATA_DIR` = `/data`
5. Set Start Command to `npm start`.
6. Open Railway → your service → Deployments → latest deployment → View Logs.
7. The pairing code is printed in those logs. On your phone: WhatsApp → Linked devices → Link with phone number, then enter the code.
8. After successful connection, the bot sends a WhatsApp confirmation message to the owner number. If the connection drops, it attempts to notify the owner and reconnect. If WhatsApp reports a logged-out session, it prints a log notice and attempts an owner notification if the socket still permits sending.

## Session behavior
- Existing valid auth files are reused. The bot will not generate a new pairing code when already registered.
- For a fresh pairing, the persistent auth folder must not already contain a registered session.
- Do not delete the auth folder unless you intentionally want to unlink/re-pair the bot.
- Never share or upload the auth folder.

## Node version
Use Node.js 20 or newer (Node.js 22 recommended). Baileys v7 release candidate requires a modern Node runtime. Do not run this build on Node 16.

## Implemented in this starter
Core: `.menu`, `.ping`, `.alive`, `.owner`, `.runtime`, `.info`, `.pair`, `.health`
Owner: `.public`, `.self`, `.mode`, `.prefix`, `.autoread`, `.autotyping`, `.setbio`, `.restart`
Group admin: `.add`, `.kick`, `.promote`, `.demote`, `.mute`, `.unmute`, `.tagall`, `.hidetag`, `.antilink`, `.welcome`, `.goodbye`, `.setdesc`, `.setname`, `.linkgc`, `.listadmin`, `.groupinfo`, `.revoke`, `.open`, `.close`, `.disappearing`
Tools/fun: `.calc`, `.coinflip`, `.dice`, `.8ball`, `.joke`, `.truth`, `.dare`, `.riddle`, `.compliment`, `.motivate`, `.shayari`, `.goodnight`

Other commands from the longer menu (downloaders, AI, image/video, anime, translation, weather, premium storage, broadcast, anti-delete, etc.) need their own integrations and are not implemented as working features in this starter.

## Important
Baileys is an unofficial WhatsApp Web client library. WhatsApp protocol changes can affect connectivity. No code can guarantee uninterrupted login or zero deployment errors.
