# Aitmad MD Bot — Railway starter

## Important scope note
This is a working starter for the WhatsApp connection, console pairing flow, persistent auth (when Railway Volume is mounted), health endpoint, core commands, selected group administration commands, and basic utility/fun commands.

The complete menu supplied by the owner is **not all implemented in this first build**. Commands that need external services (downloaders, weather, translation, AI, image tools, anime, etc.) deliberately return a clear "integration not configured" response instead of pretending to work. Add API credentials and modules before enabling those features.

## Requirements
- Node.js 20+ (Node.js 22 recommended)
- Railway service with a persistent Volume mounted at `/data`
- WhatsApp account that you own or are authorized to link

## Railway setup
1. Upload this project to a GitHub repository.
2. Create a Railway project and deploy the repository.
3. Add a Volume and mount it at `/data`. This preserves `/data/auth_info` and `/data/settings.json` across deployments.
4. Add Railway Variables:
   - `PAIRING_NUMBER` = your number with country code, digits only (example format: `923001234567`)
   - `OWNER_NUMBER` = your owner number, digits only
   - `OWNER_NAME` = `Aitmad`
   - `PREFIX` = `.`
   - `AUTH_DIR` = `/data/auth_info`
   - `DATA_DIR` = `/data`
5. Start command: `npm start`
6. Healthcheck path: `/health`
7. Deploy, then open the deployment logs. The pairing code is printed there, not in WhatsApp chat.
8. On your phone: WhatsApp > Linked devices > Link a device > Link with phone number, then enter the code.

## Commands currently implemented
- Core: `.menu`, `.ping`, `.alive`, `.owner`, `.runtime`, `.info`, `.health`, `.pair`
- Owner: `.public`, `.self`, `.mode`, `.prefix`, `.autoread`, `.autotyping`, `.setbio`, `.restart`
- Group admin: `.add`, `.kick`, `.promote`, `.demote`, `.mute`, `.unmute`, `.tagall`, `.hidetag`, `.antilink`, `.welcome`, `.goodbye`, `.setdesc`, `.setname`, `.linkgc`, `.listadmin`, `.warn`, `.resetwarn`, `.groupinfo`, `.revoke`, `.open`, `.close`, `.disappearing`
- Basic tools/fun: `.calc`, `.coinflip`, `.dice`, `.8ball`, `.joke`, `.compliment`, `.motivate`, `.goodnight`, `.truth`, `.dare`, `.riddle`, `.shayari`

## Not yet integrated
Downloaders, AI chat, media conversion, sticker/image processing, weather, translation, anime, channel automation, premium database, broadcast, anti-delete, and other commands that require external APIs, databases, or additional privacy/security decisions.

## Security notes
- Never share your pairing code or the `/data/auth_info` folder.
- Do not commit `.env` or authentication files to GitHub.
- Use commands only in groups where you have permission.
- Avoid bulk unsolicited messaging. The project does not include mass broadcast.
- `.vv` is not implemented as a view-once bypass.
- Baileys is an unofficial WhatsApp Web client library; WhatsApp may change its protocol and disconnect linked clients.

## Local checks
```bash
npm install
npm run check
npm start
```
