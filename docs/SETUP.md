# Jarvis setup (step by step)

Jarvis runs on a small server on the internet, not on your PC. Your PC is only used to send the bot to the server once, and to copy recordings when you want them.

**Never paste the bot token or any password into a chat.** The token is typed only on the server, at step C4.

## Which server

| Rank | Server | Price | What you get | Catch |
|---|---|---|---|---|
| 1 | **Google Cloud free e2-micro** | free machine and 30 GB disk; the public address may cost about $3.65 a month | 1 GB RAM, runs all the time | US regions only, card required, one free machine per billing account |
| 2 | Azure free account (B2ats v2) | free for 12 months | 1 GB RAM, Middle East regions exist (free size not always available) | card required, you must switch to pay-as-you-go after 30 days, billed after 12 months |
| 3 | Fly.io free plan | $5 of use per month | small 512 MB machine in Europe | card required, **no spending cap**; this installer does not support it |

Cheapest paid without a long contract, to compare: Fly.io 1 GB about $7 a month, pay per use; OVHcloud VPS-1 (4 GB) from $4.54 but it was sold out in Europe.

**Jarvis uses little:** about 140 MB of memory when idle, about 240 MB while four people talk with voice commands on (measured in a test, without a live Discord connection).

**What works on 1 GB (lite):** call recorder, rooms, moderation, games, levels, tickets, music from allowed sources, music web page, written commands to Jarvis (free Groq or Gemini key).
**The wake word works on lite:** say "Jarvis" out loud, then the command (needs a free `GROQ_API_KEY`, see "Saying Jarvis" below).
**Not on 1 GB:** a voice that reads any sentence. Jarvis says only sentences recorded beforehand; anything else it writes in the chat.

**Read this before Google**
- You already have a free Google machine that another tool used. **Using it for Jarvis is your decision.** Only one free e2-micro exists per billing account; a second one is charged.
- Google lists a public IPv4 address at $0.005 an hour with only one free hour. Check **Billing > Reports** for what your machine costs now. Reusing it adds no new address cost.
- Choose the **Standard** network tier: Google lists the first 200 GB per month free there. The Premium tier gives only 1 GB free.
- Oracle was tried and did not work.

Read on 26 Dec 2026: [Google free tier](https://docs.cloud.google.com/free/docs/free-cloud-features), [Google network prices](https://cloud.google.com/vpc/network-pricing), [Azure](https://azure.microsoft.com/en-us/pricing/purchase-options/azure-account), [Fly.io](https://fly.io/pricing.md).

## A) Create the Discord application

1. Open https://discord.com/developers/applications and sign in. Press **New Application**, name it `Jarvis`, accept the terms. You see the application's "General Information" page.
2. Left menu **Installation**: set **Install Link** to **None**, save. (Needed before the next switch.)
3. Left menu **Bot**: turn **Public Bot** OFF, so only you can add it to servers. Leave **Requires OAuth2 Code Grant** OFF.
4. Same page, **Privileged Gateway Intents**:
   - **Server Members Intent** ON (welcome, roles, levels, moving people).
   - **Message Content Intent** ON (moderation, games, tickets, message logs).
   - **Presence Intent** OFF (not needed).
   Press **Save Changes**.
5. Do nothing with the token yet. At step C4 you come back to this page and press **Reset Token**.

## B) Get the server (Google Cloud)

1. On your PC open PowerShell (Start menu, type `powershell`) and run:
   `ssh-keygen -t ed25519 -C jarvis -f "$env:USERPROFILE\.ssh\jarvis_ed25519"`
   (If it says the folder does not exist, run `mkdir "$env:USERPROFILE\.ssh"` first.) Choose a passphrase or press Enter twice. The file ending in `.pub` is public; the other one never leaves your PC.
2. Show the public key: `type "$env:USERPROFILE\.ssh\jarvis_ed25519.pub"`. It is one line that ends in `jarvis`, and `jarvis` will be your user name.
3. Open https://console.cloud.google.com, **Compute Engine > VM instances**.
4. **To reuse your existing machine:** click its name, **Edit**, under **SSH Keys** press **Add item**, paste the line, **Save**. Check that its operating system is Ubuntu (22.04 or 24.04) and that it has 8 GB of free disk. At step C answer **y** to "does this server also run other things".
   **Or, only if you have no free machine,** press **Create instance**: region `us-east1` (the closest free one to Europe), type **e2-micro**, boot disk **Ubuntu 24.04**, **Standard persistent disk**, 30 GB; under **Networking** set **Network Service Tier: Standard**; under **Security > SSH keys** paste the line. Press **Create**. The price estimate on that page does not show the free tier discount.
5. When it shows a green tick, copy the **External IP**.
6. Test: `ssh -i "$env:USERPROFILE\.ssh\jarvis_ed25519" jarvis@IP`. The first time type `yes`. You should see a prompt ending in `$`. Type `exit`.

The bot sits in the US while your friends' voice server is in Europe or the Gulf. Only Jarvis's own sound and reactions are delayed (a fraction of a second, an estimate); your voices do not travel through it any slower.

**Using Azure instead:** create an Ubuntu 24.04 virtual machine, size B2ats v2, in UAE North if offered, paste the same key, user name `jarvis`. Steps C to F are the same.

## C) Install

1. Put the whole `bot` folder on your PC.
2. Double-click `bot\deploy\pc\SEND_BOT.bat`. Enter the server IP and user name (asked once).
3. You see `Packing...`, `Uploading...`, `Installing on the server...`, then sections starting with `==`. It takes several minutes.
4. At **Bot token**: in the Developer Portal, **Bot** page, press **Reset Token**, **Copy**. Right-click in the black window to paste, press Enter. **Nothing appears while pasting, that is normal.**
5. At the end you see `Jarvis is running`. If you see `Installed, not started`, sign in to the server (B5) and run `sudo jarvisctl token`.

The first time, it asks whether the server also runs other things. If you answer **y**, it does not touch the firewall, SSH or reboot settings.

The installer picks **full** on servers with 4 GB RAM or more, otherwise **lite** (1 GB: the wake word is local, speech to text is done by Groq, the voice is recorded sentences only). To change it later, on the server edit `/opt/jarvis/compose.env` (`JARVIS_PROFILE=lite` or `full`, `JARVIS_MEM=700m` or `6000m`), then run SEND_BOT again.

## D) Invite Jarvis to your server

1. Sign in to the server (B5) and run: `sudo jarvisctl logs 500 | grep "invite link"`
2. Open that link in your browser, choose your Discord server, press **Authorize**. Jarvis appears in the member list, online.
3. In **Server Settings > Roles**, drag the **Jarvis** role above the roles of the people it should manage.

## E) First test

1. In any channel type `/status`. You see a private list: 🟢 on, ⚪ off (with the reason), 🔴 failed.
2. Type `/help`. You see the commands.
3. Join a voice room, type `/record`. Jarvis joins, shows `[REC]` in its name and posts consent buttons. Press **موافق / Yes**, talk, then `/stoprec`.
4. On your PC double-click `bot\deploy\pc\FETCH_CALLS.bat`. You see `Copied and verified: N` and the files are in `Videos\OBS Streams\calls\`.

Recording is allowed for the server owner only, unless you add user IDs to `allow_user_ids` in `config.json` (copy `config.example.json`), then run SEND_BOT again.
**The server deletes recordings after 14 days**, so run FETCH_CALLS before that. Recordings are limited to 10 GB.

## F) Optional: the web music player (off by default)

The player runs inside the server only. To open it on phones it needs an HTTPS address through a free Cloudflare Tunnel; no port is opened on the server. It uses a subdomain of a domain you own on Cloudflare, so **decide first whether you want to use one** (nothing does it for you). A domain whose DNS is only at Bluehost cannot be used unless its DNS is on Cloudflare.

1. In the Cloudflare dashboard open **Zero Trust > Networks > Tunnels** (may also be listed as **Connectors**), **Create a tunnel**, type **Cloudflared**, name it `jarvis`. Copy only the long token from the shown command (the text after `--token` or `service install`).
2. In the tunnel add a **Public hostname**: your subdomain (for example `music.yourdomain.com`), service type **HTTP**, URL `localhost:8787`.
3. On the server: `sudo jarvisctl tunnel on`, paste the token (nothing appears), then type `https://music.yourdomain.com`.
4. In `config.json` set `"webplayer": { "ip_header": "cf-connecting-ip" }` inside `"modules"`, then run SEND_BOT again.
5. In Discord type `/status`: the webplayer line shows your address. `/web` gives you your own login link; do not share it.

To switch it off: `sudo jarvisctl tunnel off`.

## Saying "Jarvis" out loud (lite, 1 GB)

The server itself only listens for the word "Jarvis". Only after it hears it, that one command (8 seconds at most, that one person) is sent to Groq to be turned into text. For one minute after the name, that person can go on without it, and what they say is sent too (`"window_ms"` under `"speech"`, 0 = off). Arabic and English both work.

1. Make a free key at [console.groq.com/keys](https://console.groq.com/keys). Never send it in a chat.
2. Sign in to the server (B5), run `sudo jarvisctl key GROQ_API_KEY`, right-click to paste, press Enter (nothing appears). No other key is needed.
3. In Discord, join a voice room and type `/listen on:True`. Each person presses **Yes** for themselves; people who did not are not listened to.
4. Say "Hey Jarvis, play ..." or "يا جارفيس شغل ...". If the song is not in the allowed sources, a Watch Together button appears in the chat.

- "Hey Jarvis" is heard best; "يا جارفيس" is missed often, so try "جارفيس" or "Hey Jarvis" if it does not answer.
- There is a daily limit of 95 voice commands (`"groq_per_day"` under `"speech"` in `config.json`).
- To switch cloud speech off: in `config.json` set `"speech": { "cloud_audio": false }` inside `"modules"`, then run SEND_BOT again.

## Optional keys (skip if unsure)

On the server: `sudo nano /opt/jarvis/.env`, add a line, save (Ctrl+O, Enter, Ctrl+X), then `sudo jarvisctl restart`.

- `TRANSLATE_URL=` (optional): turns on translation; the address of a LibreTranslate-compatible service.
- `TRANSLATE_KEY=` (optional): the key for that service, only if it asks for one.
- `RIOT_API_KEY=` (optional): turns on Riot game stats.
- `YOUTUBE_API_KEY=` (optional): turns on YouTube search (music page and watch features); a free key from Google Cloud Console, "YouTube Data API v3".
- `GROQ_API_KEY=` or `GEMINI_API_KEY=` (optional): `GROQ_API_KEY` is also what voice commands need. Lets Jarvis understand free-form written requests. Free plans have daily limits.
- `JAMENDO_CLIENT_ID=` (optional): turns on the Jamendo free music library.

## Everyday use (on the server)

- `sudo jarvisctl status` shows running state, disk and memory.
- `sudo jarvisctl logs` shows the latest messages.
- `sudo jarvisctl restart` / `stop` / `start`.
- Update: double-click SEND_BOT.bat again. A version that fails is undone by itself.
- `sudo jarvisctl rollback` goes back one version.
- Backups: every night in `/opt/jarvis/backups` (14 kept). They are on the same server, so sometimes copy one to your PC:
  `sudo jarvisctl backup`, then `sudo cp /opt/jarvis/backups/NAME.db.gz ~/ && sudo chown $USER ~/NAME.db.gz`, then on the PC `scp -i "$env:USERPROFILE\.ssh\jarvis_ed25519" jarvis@IP:NAME.db.gz .`
- Restore a backup: `sudo jarvisctl stop`, then
  `sudo bash -c 'cd /opt/jarvis && gunzip -c backups/NAME.db.gz > data/jarvis.db && rm -f data/jarvis.db-wal data/jarvis.db-shm && chown --reference=data data/jarvis.db'`,
  then `sudo jarvisctl start`.

## Voice region

Jarvis and your friends meet on a Discord voice server. To fix it: voice channel > **Edit Channel** > **Overview** > **Region Override**. Try the choices closest to you (for example Rotterdam, or Dubai if it is listed) and keep the one with the lowest ping.
