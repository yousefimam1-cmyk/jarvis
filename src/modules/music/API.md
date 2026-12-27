# Music API for other modules (web player, assistant)
`import { searchAll, resolve, playerOf, libraryOf, webOpen } from '../music/index.js'` and pass any module's `ctx` (they find their data through `ctx.db`). Only after `init`. Prefer the actions when a person asked for it: they check rooms, votes and levels.
## Search
- `await searchAll(ctx, guildId, text, {limit})` -> tracks inside the bot, best real match first (`score`), `[]` when none is really that song.
- `await resolve(ctx, guildId, textOrLink)` -> `{tracks, kind}` or `{missing:true, kind, query, url}` (kind: text, youtube, soundcloud, spotify, ...).
- `libraryOf(ctx)`: `.search(guildId, q, limit)` rows with `id,title,artist,duration,file,gain,score`; `.pick(guildId, q)` the one to play or null; `.rows(guildId)`, `.get(id, guildId)`, `.toTrack(row)`, `.count(guildId)`. `file` is a path on the server: never send it to a browser, use `id`.
- `lib/text.js`: `norm`, `coverage(query, text)` 0..1 across Arabic, Franco, Latin, ë and odd caps ("kant change" = "Kant changë"); `lib/aliases.js`: `expand(query)` turns "يوزي" into "lil uzi vert". Good for ranking YouTube results as well. Names come from `mc/jarvis/music-taste.md`; use that file for test searches. It is names only: no Spotify data for playback.
## Queue
`playerOf(ctx, guildId)`: `current, queue[], history[], paused, loop, filter, volume, position()` (s), events `change`, `start`, `failed`. Methods: `add, skip, previous, pause, resume, seek, setVolume, shuffle, remove, move, stop`.
Track: `{source, title, artist, duration, live, page, license, art, id|url, by}`. Sources: library, radio, audius, jamendo, archive, direct. Show `artist`, `page` and `license` where they exist (the licences ask for it).
## Playlists
`libraryOf(ctx).playlists(guildId, userId)`, `.playlist(guildId, userId, name)`, `.savePlaylist(guildId, ownerId | '' for the server, name, tracks)`, `.deletePlaylist(...)`.
## Bus
- You -> music: `webplayer.open {guildId, userId, open:true|false}` when a person opens or closes the page.
- music -> you: `music.web {guildId, userId, cmd, query|url, value}`. `play` (query or url) when the song is not inside the bot and that person's page is open; `pause, resume, skip, previous, stop, volume, seek, loop, shuffle` when nothing plays inside the bot. `value` = the argument.
- music -> all: `music.state {guildId}` after every change.
## Actions
music.play, search, pause, resume, skip, previous, stop, now, queue, loop, shuffle, volume, seek, filter, remove, move, clear, radio, stations, always, source_order, playlist_save/play/list/delete, library_search/edit/delete/scan/channel, request, requests, request_done. watch.start opens YouTube Watch Together.
## Rules
YouTube and Spotify sound never goes through the bot. SoundCloud: title only. SomaFM asked not to be linked: blocked.
## Sources (files)
- `radio.js`: Radio Browser. `radioSearch(q, {open, exact, ...api})` gives stations that answer now; "radio <name|country|kind>". Playlists (m3u, pls) are opened with the same address checks; HLS from the directory is not played.
- `more.js`: `special(q)` recognises "surah kahf", "latest episode of <show>", "podcast <show> episode 12", "audiobook <title>"; `openSpecial()` turns it into tracks. `songSources(config)`: Wikimedia Commons (config `commons`).
- Song searches run together and each has 2.5 s; one that fails or is slow is skipped with a log line.
## Radio
`/radio station:` and `music.radio {station?}`: name, country, kind of music or language; without a station a popular one that answers. Autocomplete: built-in list plus `suggest()` (1.5 s limit, 10 min cache). Quran stations are filtered everywhere (`QURAN` in radio.js); surahs by name stay in more.js.
## Not found
A request to play something gets the closest thing: `resolve()` then returns `guess` (what was asked) and the answer says "I could not find X, so here is Y." Order: library exact, library by sound (`closest.js`), other sources, station of that name, library near / same singer, other sources with the same words, radio of that kind, a mixed library song, a popular station. No guess for surahs, links without a title, or `source_order youtube` in text.
