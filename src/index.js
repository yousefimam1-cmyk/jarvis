// Jarvis start file.  node src/index.js          run the bot
//                     node src/index.js --check  load everything, print problems, do not log in
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, GatewayIntentBits } from 'discord.js';
import { loadConfig, loadEnv } from './core/config.js';
import { createLogger, setLevel } from './core/log.js';
import { openDb } from './core/db.js';
import { createCore, discover } from './core/loader.js';
import { createVoice } from './core/voice.js';
import { inviteUrl } from './core/permissions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = createLogger('core');
const checkOnly = process.argv.includes('--check');

async function main() {
  const config = loadConfig(ROOT);
  setLevel(config.log_level);
  const { DISCORD_TOKEN: token } = loadEnv(ROOT, ['DISCORD_TOKEN']);
  if (!token && !checkOnly) {
    log.error('DISCORD_TOKEN is missing. Put it in the .env file next to package.json (never in a chat).');
    process.exitCode = 78; // configuration error: the service should not restart in a loop
    return;
  }
  const db = openDb(checkOnly ? ':memory:' : path.join(config.data_dir, 'jarvis.db'));

  // Modules first (they say which intents are needed), then the client, then init().
  const found = await discover(path.join(ROOT, 'src', 'modules'), { config, log });
  const intents = [...new Set([GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, ...found.flatMap((m) => m.def?.intents ?? [])])];
  const partials = [...new Set(found.flatMap((m) => m.def?.partials ?? []))];
  const client = new Client({ intents, partials, allowedMentions: { parse: [], repliedUser: false } });
  const core = createCore({
    client, config, db, log, getEnv: (names) => loadEnv(ROOT, names.filter((n) => n !== 'DISCORD_TOKEN')),
    voice: ({ consent, bus }) => createVoice({ client, consent, bus, log: log.child('voice') }),
  });
  for (const m of found) core.add(m);

  if (checkOnly) {
    core.commandJson();
    for (const m of core.mods.values()) log.info(`${m.name}: ${m.state}${m.reason ? ` (${m.reason})` : ''}`);
    log.info(`${core.commandJson().length} commands, ${core.actions.list().length} actions`);
    if ([...core.mods.values()].some((m) => m.state === 'failed')) process.exitCode = 1;
    client.destroy();
    db.close();
    return;
  }

  let stopping = false;
  const shutdown = async (why, code = 0) => {
    if (stopping) return;
    stopping = true;
    log.info(`stopping (${why})`);
    setTimeout(() => process.exit(code || 1), 15_000).unref();
    await core.stop().catch((e) => log.error('stop:', e));
    await client.destroy().catch(() => {});
    db.close();
    process.exit(code);
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => void shutdown(s));
  process.on('unhandledRejection', (e) => log.error('unhandled:', e));
  process.on('uncaughtException', (e) => { if (e?.code === 'ERR_SOCKET_DGRAM_NOT_RUNNING') { log.warn('sound sent after the call closed, ignored'); return; } log.error('crash:', e); void shutdown('crash', 1); });
  client.on('error', (e) => log.error('discord:', e));
  client.on('invalidated', () => void shutdown('session invalidated', 1));

  const served = (g) => !config.guild_ids.length || config.guild_ids.includes(g.id);
  const register = async (g) => {
    if (!served(g)) { log.warn(`not serving server ${g.id}: it is not in guild_ids`); return; }
    try { await g.commands.set(core.commandJson()); log.info(`commands ready in ${g.name}`); } catch (e) { log.error(`commands in ${g.name}:`, e); }
  };

  client.once('clientReady', async () => {
    log.info(`logged in as ${client.user.username}`);
    log.info(`invite link: ${inviteUrl(client.application.id, core.active().map((m) => m.def))}`);
    await core.voice.clearSigns();
    await core.init();
    // Events are attached after init, so a module never sees one before it is ready.
    client.on('voiceStateUpdate', core.voice.handleVoiceState);
    client.on('guildMemberUpdate', core.voice.handleMemberUpdate);
    client.on('guildCreate', register);
    for (const name of core.eventNames()) {
      if (name === 'clientReady') continue;
      client.on(name, (...args) => {
        const guildId = args.map((a) => a?.guildId ?? a?.guild?.id).find(Boolean);
        if (guildId && config.guild_ids.length && !config.guild_ids.includes(guildId)) return;
        void core.dispatchEvent(name, ...args);
      });
    }
    await core.dispatchEvent('clientReady', client);
    for (const g of client.guilds.cache.values()) await register(g);
    for (const m of core.mods.values()) log.info(`module ${m.name}: ${m.state}${m.reason ? ` (${m.reason})` : ''}`);
  });

  try { await client.login(token); } catch (e) {
    if (e.code === 'TokenInvalid' || e.status === 401) { log.error('Discord refused the token. Reset it in the Developer Portal and put the new one in .env.'); await shutdown('bad token', 78); }
    if (/disallowed intents/i.test(e.message)) { log.error('Turn on "Server Members Intent" and "Message Content Intent" in the Developer Portal > Bot.'); await shutdown('intents', 78); }
    throw e;
  }
}
main().catch((e) => { log.error('could not start:', e); process.exit(1); });
