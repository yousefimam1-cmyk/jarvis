# Core interfaces are usable
Tests: import `createTestBot` from `src/core/testkit.js` (usage at the top of the file; example: `test/core.test.js`). Run one module: `node --test src/modules/<name>/`. Load check without login: `node src/index.js --check`.

## Module (src/modules/<name>/index.js, default export)
Contract fields plus these optional ones:
- `strings: {ar:{key:'..{x}..'}, en:{..}}` for `ctx.t(key, vars, locale)`; `ctx.both(key, vars)` = Arabic line + English line
- `defaults: {}` merged under `config.modules.<name>`; `enabled:false` there switches a module off
- `env: ['GROQ_API_KEY']` -> `ctx.env.GROQ_API_KEY` (from .env, hidden in logs). Missing: `ctx.disable('GROQ_API_KEY is missing')` in init
- `partials: []`, `status(ctx) -> 'short text'` for /status, `forget(userId, ctx)` for /forgetme
- `onComponent(interaction, ctx, parts)` for buttons, menus and forms with customId `<name>:a:b` (parts = ['a','b'])
- command `autocomplete(interaction, ctx)`; a command without `level` counts as owner only
- events: Discord event names; `clientReady` is sent after init

## ctx
- `db`: better-sqlite3; `db.migrate('<name>', [sql, ...])` (append only), `db.kv('<name>').get/set/delete/keys`
- `actions.invoke(name, args, {member, guild, channel, source:'voice'|'text'|'slash'})` -> `{ok, code, say_ar, say_en}`; `actions.slash(interaction, name, args, {ephemeral})` runs and answers; `actions.list(member)` for an LLM tool list. An action may add `permissions:[flags]` (needed from the member) and `confirmText(args, {member,guild,channel})`
- `confirm(interactionOrChannel, text, member)` -> true only if that member pressed yes within 30 s
- `consent.has/state/set/revoke(userId, 'record'|'listen')`, `ask(channel, userIds, kind, {intro})`, `onAnswer(kind, fn)`; bus event `consent {userId, kind, yes}`
- `voice.join(channel, owner, {move})` throws code BUSY / NOT_READY; `leave`, `current`, `play(guildId, readable, {kind, type:'raw'|'opus'|'arbitrary', volume})` (raw = s16le 48 kHz stereo; use 'arbitrary' for mp3/wav/ogg bytes), handle: `stop pause resume setVolume on('end', reason) positionMs`
- `voice.onUserOpus(guildId, cb(userId, packet, tMs, {sequence,timestamp,ssrc}), {kind:'record'|'listen'})` -> unsubscribe; only people with that consent. No packets = silence.
- `voice.sign(guildId, 'REC'|'LISTEN', on)` shows it in the nickname; it throws if refused: then do not start
- bus: `voice:up {first}`, `voice:down`, `voice:moved {from,to}`, `voice:left {reason}`, `voice:sign-lost` (all with guildId)
- `src/core/opus.js`: `createDecoder/createEncoder/packetSamples`. Close decoders.
- Mentions are off by default: pass `allowedMentions` to ping somebody.
- `i.locale` is already Jarvis's own language ('ar'|'en') for that person when your code gets an interaction; outside interactions use `ctx.langOf(guildId, userId)`
- `forget()` may return `{kept:{ar,en}}` if something must stay (the user is told)
