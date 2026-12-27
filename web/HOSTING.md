# Music page: hosting, opening it, and memory
Checked 26 Dec 2026. The bot serves the page itself (`src/modules/webplayer`), on `127.0.0.1:8787` only. Nothing else has to be installed for the page.

## Settings (config.json, `modules.webplayer`)
`public_url` (`https://music.example.com`), `port`, `host`, `allow_localhost` (default false), `link_minutes` 5, `session_days` 30, `ip_header` (`"cf-connecting-ip"` behind Cloudflare, else leave null), `region` "EG".
If `public_url` is empty, the bot reads `data/web_url.txt` each time, so a script can write a new tunnel address there without a restart.
`.env`: `YOUTUBE_API_KEY` is optional. Without it, search by name is off and pasted links work.
The page refuses any address other than `public_url`, so set it before the first try. Health check: `GET http://127.0.0.1:8787/healthz`.

## HTTPS without opening a port
| Option | Cost | Account | Address | Limits | Use it for |
|---|---|---|---|---|---|
| **Cloudflare Tunnel (named)** | not stated on the page read; confirm | Cloudflare, and a domain that is on Cloudflare | own, fixed | outbound port 7844 | **best for daily use** |
| **Tailscale Funnel** | on all plans, including free | Tailscale (server only, visitors need nothing) | `name.tailnet.ts.net` | beta; ports 443, 8443, 10000; a bandwidth cap that cannot be changed | best if there is no domain |
| Cloudflare quick tunnel | free | none | new random address at every start | no uptime promise, 200 requests at once, meant for tests | first try, **no signup** |
| ngrok free | free | ngrok | one fixed `*.ngrok-free.app` | 1 GB and 20,000 requests a month; a warning page once every 7 days | backup |
| SSH forward, one PC only | free | none | `http://localhost:8787` | works only while ssh is open | Slade alone, nothing public |

Only control messages pass through the tunnel: call audio goes through Discord and YouTube goes straight to the browser.
Sources: [quick tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/), [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/), [Funnel](https://tailscale.com/docs/features/tailscale-funnel), [ngrok](https://ngrok.com/docs/pricing-limits/free-plan-limits).

Commands (install the tools from their publishers' own packages; none of this was run here):
- Quick: `cloudflared tunnel --url http://127.0.0.1:8787`, then write the printed `https://....trycloudflare.com` to `data/web_url.txt`. People log in again after each restart, because the cookie belongs to the address.
- Named: `cloudflared tunnel run --token-file <file>`, with the public hostname pointing to `http://127.0.0.1:8787`. The token is a secret: keep it in the server's `.env` style files, never in chat.
- Funnel: `tailscale funnel --bg 8787`.
- SSH: `"allow_localhost": true`, then on the PC `ssh -N -L 8787:127.0.0.1:8787 user@server`.

**In Docker** `127.0.0.1` is the container's own. Run the tunnel in the same network space instead of publishing a port: a second service with `network_mode: "service:bot"`. Keep `host` at `127.0.0.1`.
The tunnel must pass WebSocket upgrades and the original `Host` header. Do not put an access page that removes the `Referer` header in front: YouTube's player then stops with error 153.

## Lightest way to open it on Windows
1. **A tab, or an installed app (Chrome or Edge menu > install this page), in the browser that is already open.** Only the page's own process is added. The installed app is the same browser in its own small window.
2. Not a second browser: that adds a whole browser (see "whole browser" below).
3. Not Tauri / WebView2: Microsoft says each WebView2 [creates its own browser, page and GPU processes](https://learn.microsoft.com/microsoft-edge/webview2/concepts/performance), so nothing is shared with the open Chrome. One old test (2021) [showed about 270 MB](https://dev.to/noseratio/comparing-process-working-sets-of-webview-based-windows-desktop-apps-5dkk) for a WebView2 app with a web page. An unsigned exe is also [blocked by Smart App Control](https://support.microsoft.com/windows/smart-app-control-faq-285ea03d-fa88-4d56-882e-6698afdb7003) when Microsoft's cloud does not know it, and one app cannot be let through.
4. Browser against browser, if nothing is open: [Notebookcheck, Windows 10, March 2025](https://www.notebookcheck.net/Checking-how-much-RAM-popular-Web-browsers-use.975889.0.html), same pages: Brave 860 MB (its ad blocker removes content), Firefox 1327, Edge 1486, Chrome 1516. Browser order changes between tests. We did not measure Windows.

Chrome's [Memory Saver](https://support.google.com/chrome/answer/12929150) may put the remote to sleep in the background and frees its memory; it reloads by itself when opened. To let Jarvis's voice commands reach the page at any time, add the address under Settings > Performance > Always keep these sites active.

## The real number on Slade's PC
With the page open, press **Shift + Esc** in Chrome or Edge and read "Memory footprint" next to **Jarvis**, plus **youtube.com** under it while a song plays. Windows Task Manager shows the browser's processes mixed together.

## Measured memory (26 Dec 2026, `web/test/ram.mjs`)
Linux workspace, Chrome for Testing 159, real window, no graphics card, fresh browser each time, 20 s after the state was reached. PSS of all browser processes, median of 3 runs. **Windows will show other numbers**; the differences are the useful part.

| Case | Whole browser | Added to an empty tab | Page's own JS |
|---|---|---|---|
| Empty tab | 360 MB | 0 | 0.5 MB |
| Remote, nothing playing | 388 MB | **+28 MB** | 2.1 MB |
| Remote, song in the room | 391 MB | **+31 MB** | 2.1 MB |
| Remote as an app window | 359 MB | -1 MB (no tab bar) | 1.9 MB |
| Lightest mode, YouTube playing, 200 px | 540 MB | **+180 MB** | 2.4 MB |
| Normal mode, YouTube playing, 300 px + covers | 543 MB | +183 MB | 2.4 MB |
| 20 s after stop, player removed | 426 MB | +66 MB (browser keeps some caches and helper processes) | 2.4 MB |
| music.youtube.com, home page | 600 MB | +240 MB | 27.5 MB |
| music.youtube.com, same song playing | 633 MB (626 to 679) | about +270 MB | 37 MB |

The last row comes from 3 runs in separate sessions: in 3 other runs Google showed an "unusual traffic" check to this workspace, and it was left alone. Almost all of the +180 MB is YouTube's own player: no page can make it smaller. The remote has none of it.
Not measured: Windows, Edge, Firefox, WebView2/Tauri, a long session (hours), signed-in YouTube Music.
Page weight: 76 KB for all files, uncompressed, without covers (what loads at first is about 21 KB: HTML, CSS and JS compressed, plus the small icon).

## YouTube rules that shape the page ([functionality](https://developers.google.com/youtube/terms/required-minimum-functionality), [policies](https://developers.google.com/youtube/terms/developer-policies), [branding](https://developers.google.com/youtube/terms/branding-guidelines))
- The player is at least 200 x 200 px, whole and uncovered. Messages and settings never lie on top of it.
- No background player (III.I.9): when the page is hidden, minimised or switched away from, the song **pauses** and goes on when it is visible again. For music during a full-screen game use "في الروم", or the "افتح في YouTube Music" button.
- Jarvis never touches YouTube's sound. YouTube songs cannot go into the call as audio.
- Search results keep their text and are never mixed with other sources. Songs are listed before videos; the policy says nothing about order.
- 60 px covers do not start a song (the rule for a picture that does is 120 x 70 px); the title does.
- The official logo, YouTube's terms and the privacy page are always linked, and everybody accepts them once. Saved songs are read again or deleted within 30 days.
- Name search has its own limit: [100 a day per key](https://developers.google.com/youtube/v3/determine_quota_cost). The page stops at 95 and keeps results for 12 hours in memory.
- Remaining risk: the policy forbids a substitute for a YouTube app without real added value. Ours is a private remote for a Discord room, but YouTube decides that, not us.
- Embedding of songs: on 26 Dec 2026 we played 24 album-audio ("Topic") uploads (Amr Diab, Cairokee, Wegz, Fairuz, The Weeknd, Dua Lipa) and 8 videos in the official player: 32 of 32 played. Blocks can differ by country and by site address.

## Tests
`node --test "src/modules/webplayer/*.test.js"` · `PLAYWRIGHT=<path> node web/test/shots.mjs <folder>` (YT=1 HEADED=1 also plays a real song) · `PLAYWRIGHT=<path> node web/test/ram.mjs 3` · look at it with invented songs: `node web/test/demo.mjs 8788`
