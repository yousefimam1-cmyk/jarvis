#!/usr/bin/env node
// First live test: can Jarvis hear people under Discord's end-to-end encryption? Saves no sound.
//   node scripts/receive-test.js <voice channel id> [seconds, default 60]
// Asks for consent in the channel chat; the time starts with the first yes. Then prints numbers per person.
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Client, GatewayIntentBits as G } from 'discord.js';
import { loadConfig, loadEnv } from '../src/core/config.js';
import { createLogger } from '../src/core/log.js';
import { openDb } from '../src/core/db.js';
import { createI18n } from '../src/core/i18n.js';
import { createConsent } from '../src/core/consent.js';
import { createVoice } from '../src/core/voice.js';
import { SILENCE, createDecoder } from '../src/core/opus.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = createLogger('receive-test');
const [channelId, secondsArg] = process.argv.slice(2);
const seconds = Math.min(1800, Math.max(5, Number(secondsArg) || 60));
if (!/^\d{15,21}$/.test(channelId ?? '')) { console.log('Usage: node scripts/receive-test.js <voice channel id> [seconds]'); process.exit(2); }
const { DISCORD_TOKEN: token } = loadEnv(ROOT, ['DISCORD_TOKEN']);
if (!token) { console.log('DISCORD_TOKEN is missing in .env'); process.exit(78); }

const client = new Client({ intents: [G.Guilds, G.GuildVoiceStates], allowedMentions: { parse: [] } });
const bus = new EventEmitter();
const consent = createConsent({ db: openDb(':memory:'), i18n: createI18n(loadConfig(ROOT).language), bus, log });   // nothing is remembered
const voice = createVoice({ client, consent, bus, log });
const people = new Map();   // id -> { name, in:[], out:[], first, last, sound, silence, gaps, broken, decoder }
const drops = [];
let t0 = null; let guildId = null;
const sec = (t = performance.now()) => ((t - (t0 ?? t)) / 1000).toFixed(1);
const person = (m) => { let p = people.get(m.id); if (!p) people.set(m.id, p = { name: m.displayName, in: [], out: [], sound: 0, silence: 0, gaps: 0, broken: 0, decoder: null, last: null, lastSilent: true, first: null }); return p; };

async function finish(code) {
  const s = voice.stats();
  const rows = [...people].map(([id, p]) => {
    const u = s.users[id] ?? { packets: 0, failed: 0, lostInTransit: 0, plain: 0 };
    p.decoder?.close();
    return { name: p.name, consent: consent.state(id, 'listen') ?? 'no answer', 'in at (s)': p.in.join(' '), 'out at (s)': p.out.join(' '), 'first sound (s)': p.first ?? '-', packets: u.packets, 'decrypt failed': u.failed, 'failed %': u.packets + u.failed ? +(100 * u.failed / (u.packets + u.failed)).toFixed(2) : 0, 'lost on the way': u.lostInTransit, 'gaps in speech': p.gaps, 'not decodable': p.broken, unencrypted: u.plain };
  });
  console.table(rows);
  console.log(`unknown stream packets: ${s.unknownSsrc} · new keys requested: ${s.recoveries} · connection drops at: ${drops.join(', ') || 'none'}`);
  const heard = rows.filter((r) => r.consent === 'yes');
  const good = heard.length > 0 && heard.every((r) => r.packets > 0 && r['failed %'] < 5 && r['not decodable'] === 0);
  console.log(good ? 'RESULT: receiving works.' : 'RESULT: NOT good enough. Send this table (it holds no secrets) before using the recorder or voice commands.');
  if (guildId) await voice.sign(guildId, 'LISTEN', false).catch(() => {});
  voice.stop();
  await client.destroy();
  process.exit(code ?? (good ? 0 : 1));
}

client.once('clientReady', async () => {
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isVoiceBased()) throw new Error('that is not a voice channel of a server Jarvis is in');
    guildId = channel.guild.id;
    client.on('voiceStateUpdate', voice.handleVoiceState);
    client.on('voiceStateUpdate', async (a, b) => {
      const m = b.member; if (!m || m.user.bot || a.channelId === b.channelId) return;
      if (b.channelId === channelId) { person(m).in.push(sec()); log.info(`${m.displayName} joined at ${sec()} s`); if (!consent.state(m.id, 'listen')) await consent.ask(channel, [m.id], 'listen').catch((e) => log.error('question:', e)); }
      else if (a.channelId === channelId) { person(m).out.push(sec()); log.info(`${m.displayName} left at ${sec()} s`); }
    });
    client.on('interactionCreate', (i) => { if (i.isButton() && i.customId.startsWith('core:consent:')) void consent.onButton(i, i.customId.split(':').slice(2)).catch((e) => log.error('button:', e)); });
    bus.on('voice:down', () => drops.push(sec()));
    bus.on('voice:left', () => { log.error('disconnected from the channel'); void finish(1); });
    bus.on('consent', ({ yes }) => { if (yes && t0 === null) { t0 = performance.now(); log.info(`first yes: measuring ${seconds} s. Everybody talk; one person leaves, one joins late.`); setTimeout(() => void finish(), seconds * 1000); } });
    await voice.join(channel, 'receive-test');
    await voice.sign(guildId, 'LISTEN', true);
    voice.onUserOpus(guildId, (id, packet, t) => {
      const m = channel.guild.members.cache.get(id); if (!m || t0 === null) return;
      const p = person(m);
      const silent = packet.equals(SILENCE);
      if (!silent) { p.first ??= sec(t); p.sound++; } else p.silence++;
      if (p.last !== null && !p.lastSilent && t - p.last > 200) p.gaps++;      // sound stopped without the usual end-of-speech packets
      p.last = t; p.lastSilent = silent;
      p.decoder ??= createDecoder();
      try { p.decoder.decode(packet); } catch { p.broken++; }
    }, { kind: 'listen' });
    const here = [...channel.members.values()].filter((m) => !m.user.bot);
    for (const m of here) person(m).in.push('start');
    await consent.ask(channel, here.map((m) => m.id), 'listen');
    log.info('connected. Waiting up to 5 minutes for somebody to press yes in the channel chat.');
    setTimeout(() => { if (t0 === null) { log.error('nobody pressed yes'); void finish(1); } }, 300_000);
  } catch (e) { log.error('test could not start:', e); await finish(1); }
});
process.on('SIGINT', () => void finish(1));
client.login(token).catch((e) => { log.error('login:', e); process.exit(1); });
