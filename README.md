# Aitmad MD Bot — Railway + Private Pairing Dashboard

## What this build does
- Requests a Baileys WhatsApp pairing code at startup.
- Shows the code on a password-protected web dashboard at `/dashboard`.
- Does not print the pairing code to Railway logs, WhatsApp chat, or a URL.
- Includes `/health` endpoint for Railway.
- Uses `/data/auth_info` for persistent WhatsApp auth and `/data/settings.json` for settings.
- Includes core commands, selected group admin commands, and basic utility/fun commands.

## Railway setup
1. Upload the files in this ZIP to the root of a private GitHub repository (do not create a nested project folder).
2. Deploy that repository to Railway.
3. Add a Railway Volume and mount it at `/data`.
4. Add these Railway Variables:
   - `OWNER_NAME` = `Aitmad`
   - `OWNER_NUMBER` = `923213512243`
   - `PAIRING_NUMBER` = `923213512243`
   - `PREFIX` = `.`
   - `AUTH_DIR` = `/data/auth_info`
   - `DATA_DIR` = `/data`
   - `DASHBOARD_USER` = `aitmad`
   - `DASHBOARD_PASSWORD` = a long, unique password of your own
5. Start command: `npm start`
6. Healthcheck path: `/health`
7. Deploy. Open the Railway-generated public domain using HTTPS and add `/dashboard`.
8. Browser asks for username/password (HTTP Basic Authentication). Enter `DASHBOARD_USER` and `DASHBOARD_PASSWORD`. Pairing code will be shown on this private page.
9. On your phone: WhatsApp > Linked devices > Link with phone number, then enter the code.

## Important
- The pairing code is an account-linking credential. Do not put it in a URL, query string, public page, screenshots, or share it with anyone.
- The dashboard uses HTTP Basic Authentication; access it only through Railway HTTPS and use a strong unique password.
- The owner phone number and pairing number are configured from Railway Variables, not embedded in application source.
- Mount a Railway Volume at `/data`; without persistent storage, the session may be lost on redeploy/restart.
- If the account is already registered in the saved auth folder, the bot reconnects using that session and will not request a new pairing code. To pair a different account, stop the service and clear only the old auth folder on the persistent volume after backing up anything needed.
- Never commit `.env`, `auth_info`, or session files to GitHub.
- Baileys is an unofficial WhatsApp Web client library; protocol changes can affect compatibility.

## Implemented command groups
Core: `.menu`, `.ping`, `.alive`, `.owner`, `.runtime`, `.info`, `.pair`, `.health`
Owner: `.public`, `.self`, `.mode`, `.prefix`, `.autoread`, `.autotyping`, `.setbio`, `.restart`
Group admin: `.add`, `.kick`, `.promote`, `.demote`, `.mute`, `.unmute`, `.tagall`, `.hidetag`, `.antilink`, `.welcome`, `.goodbye`, `.setdesc`, `.setname`, `.linkgc`, `.listadmin`, `.groupinfo`, `.revoke`, `.open`, `.close`, `.disappearing`
Tools/fun: `.calc`, `.coinflip`, `.dice`, `.8ball`, `.joke`, `.truth`, `.dare`, `.riddle`, `.compliment`, `.motivate`, `.shayari`, `.goodnight`

The remaining commands from the full menu (downloaders, AI, image/video, anime, translation, weather, premium database, broadcast, anti-delete, etc.) require their own APIs, storage, and additional modules. They are not falsely advertised as working in this starter.
