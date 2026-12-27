// Voice manager: one connection per server, shared by every module.
import { Readable } from 'node:stream';
import * as dv from '@discordjs/voice';
import { Mixer } from './mixer.js';
import { SILENCE, createEncoder } from './opus.js';
import { KINDS } from './consent.js';
import { createReceiver } from './voice-receive/index.js';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
export class VoiceError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const TAGS = /^(?:\[(?:REC|LISTEN)\]\s*)+/;
const stripTags = (n) => (n ? n.replace(TAGS, '') || null : null);

/**
 * Bus events (all with guildId): voice:up {first}, voice:down (network drop; Jarvis rejoins by itself),
 * voice:moved {from,to}, voice:left {reason:'left'|'kicked'|'failed'}, voice:sign-lost (cannot show [REC]/[LISTEN]).
 */
export function createVoice({ client, consent, bus, log, lib = dv, timing = {}, receiver = createReceiver({ log }) }) {
  const T = { ready: 20_000, kickWait: 5_000, maxBackoff: 30_000, base: 1_000, ...timing };
  const states = new Map();       // guildId -> state
  const listeners = new Map();    // guildId -> Set({cb, kind})
  const signs = new Map();        // guildId -> { tags:Set, base }

  // ---------- receiving ----------
  const subsOf = (g) => listeners.get(g) ?? new Set();

  /**
   * cb(userId, opusPacket, tMs, {sequence,timestamp,ssrc}). tMs is performance.now().
   * kind 'record' | 'listen': only packets of people whose consent for that kind is yes. Returns unsubscribe().
   */
  function onUserOpus(guildId, cb, { kind = 'listen' } = {}) {
    if (!KINDS.includes(kind)) throw new Error(`unknown consent kind ${kind}`);
    const l = { cb, kind };
    if (!listeners.has(guildId)) listeners.set(guildId, new Set());
    listeners.get(guildId).add(l);
    updateDeaf(guildId);
    return () => { subsOf(guildId).delete(l); updateDeaf(guildId); };
  }
  /** When no module listens, Jarvis shows as deafened, so people can see that it hears nothing. */
  function updateDeaf(guildId) {
    const conn = states.get(guildId)?.conn;
    const deaf = subsOf(guildId).size === 0;
    if (!conn || conn.state.status !== 'ready' || conn.joinConfig.selfDeaf === deaf) return;
    conn.rejoin({ ...conn.joinConfig, selfDeaf: deaf });
  }

  // ---------- connection ----------
  function open(st) {
    st.openedAt = Date.now();
    const guild = client.guilds.cache.get(st.guildId);
    const conn = lib.joinVoiceChannel({
      guildId: st.guildId, channelId: st.channelId, group: 'jarvis', adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: subsOf(st.guildId).size === 0, selfMute: false,
    });
    st.detach?.();
    st.detach = receiver.attach(conn, {
      wants: (userId) => [...subsOf(st.guildId)].some((l) => consent.has(userId, l.kind)),
      onPacket: (userId, packet, t, meta) => {
        for (const l of subsOf(st.guildId)) {
          if (!consent.has(userId, l.kind)) continue;
          try { l.cb(userId, packet, t, meta); } catch (e) { log.error('voice listener failed:', e); }
        }
      },
      onStuck: () => { void recreate(st); },
    });
    conn.on('error', (e) => log.warn('voice connection:', e));
    conn.on('stateChange', (o, n) => { if (st.conn === conn && o.status !== n.status) onState(st, o, n); });
    st.conn = conn;
    if (st.player) conn.subscribe(st.player);
    return conn;
  }
  function onState(st, o, n) {
    if (st.closed) return;
    if (n.status === 'ready') {
      const first = !st.everReady;
      st.everReady = true;
      updateDeaf(st.guildId);
      if (first || st.down) { st.down = false; bus.emit('voice:up', { guildId: st.guildId, first }); }
    } else if (o.status === 'ready') {
      if (!st.down) { st.down = true; bus.emit('voice:down', { guildId: st.guildId }); }
      void supervise(st);
    }
  }
  const wait = async (conn, status, ms) => { try { await lib.entersState(conn, status, ms); return true; } catch { return false; } };

  /** Keeps trying until Jarvis is back, is removed by a person, or everybody left(). */
  async function supervise(st) {
    if (st.supervising) return;
    st.supervising = true;
    try {
      for (let n = 0; !st.closed && st.conn.state.status !== 'ready'; n++) {
        const { state } = st.conn;
        if (state.status === 'disconnected' && state.reason === 0 && state.closeCode === 4014) {
          // moved, kicked, or the channel was deleted: a move continues by itself within seconds
          const back = await Promise.race([wait(st.conn, 'signalling', T.kickWait), wait(st.conn, 'connecting', T.kickWait)]);
          if (!back && st.conn.state.status === 'disconnected') { close(st, 'kicked'); return; }
        } else if (n > 0 || state.status === 'disconnected') {
          await sleep(Math.min(T.maxBackoff, T.base * 2 ** Math.min(n, 6)));
          if (st.closed || st.conn.state.status === 'ready') break;
          if (n % 3 === 2 || st.conn.state.status === 'destroyed') reopen(st); else st.conn.rejoin();
        }
        if (await wait(st.conn, 'ready', T.ready)) break;
      }
    } catch (e) { log.error('voice rejoin loop:', e); close(st, 'failed'); } finally { st.supervising = false; }
  }
  function reopen(st) {
    const old = st.conn;
    st.conn = { state: { status: 'signalling' }, joinConfig: {} };   // events of the old one no longer count
    if (old.state.status !== 'destroyed') old.destroy();
    open(st);
  }
  async function recreate(st) {
    if (st.closed) return;
    if (!st.down) { st.down = true; bus.emit('voice:down', { guildId: st.guildId }); }
    try { reopen(st); await wait(st.conn, 'ready', T.ready); } catch (e) { log.warn('voice reconnect:', e); }
    void supervise(st);
  }
  function close(st, reason) {
    if (st.closed) return;
    st.closed = true;
    states.delete(st.guildId);
    st.detach?.();
    st.mixer.stopAll('stopped');
    st.player?.stop(true);
    st.encoder?.close();
    st.encoder = null;
    if (st.conn && st.conn.state.status !== 'destroyed') st.conn.destroy?.();
    bus.emit('voice:left', { guildId: st.guildId, channelId: st.channelId, reason });
  }

  /** Joins and waits until ready. If other modules use Jarvis in another channel: VoiceError BUSY, unless {move:true}. */
  async function join(channel, owner, { move = false } = {}) {
    if (!owner) throw new Error('join(channel, owner): owner is required');
    const guildId = channel.guild.id;
    let st = states.get(guildId);
    if (st) {
      const others = [...st.owners].filter((o) => o !== owner);
      if (st.channelId !== channel.id && others.length && !move) throw new VoiceError('BUSY', `already in another channel for ${others.join(', ')}`);
      const had = st.owners.has(owner);
      st.owners.add(owner);
      await st.opening;
      if (st.channelId !== channel.id) {
        const from = st.channelId;
        st.channelId = channel.id;
        st.conn.rejoin({ ...st.conn.joinConfig, channelId: channel.id });
        bus.emit('voice:moved', { guildId, from, to: channel.id });
      }
      if (!(await wait(st.conn, 'ready', T.ready))) {
        if (!had) leave(guildId, owner);                       // who was here already stays: the reconnect goes on
        throw new VoiceError('NOT_READY', 'voice is reconnecting');
      }
      return current(guildId);
    }
    st = { guildId, channelId: channel.id, owners: new Set([owner]), mixer: new Mixer({ onError: (e) => log.error('sound end listener:', e) }) };
    states.set(guildId, st);
    st.opening = (async () => {
      try { open(st); } catch (e) { close(st, 'failed'); throw e; }
      if (!(await wait(st.conn, 'ready', T.ready)) || st.closed) { close(st, 'failed'); throw new VoiceError('NOT_READY', 'could not connect to the voice channel'); }
    })();
    await st.opening;
    return current(guildId);
  }
  /** Leaves only when no owner is left. */
  function leave(guildId, owner) {
    const st = states.get(guildId);
    if (!st || !st.owners.delete(owner) || st.owners.size) return false;
    close(st, 'left');
    return true;
  }
  function current(guildId) {
    const st = states.get(guildId);
    return st ? { guildId, channelId: st.channelId, owners: [...st.owners], ready: st.conn?.state.status === 'ready', playing: st.mixer.busy } : null;
  }

  // ---------- playing ----------
  /** type: 'raw' (s16le 48k stereo, default), 'opus' (object stream of packets), 'arbitrary' (bytes of any audio file, through ffmpeg). */
  function play(guildId, readable, opts = {}) {
    const st = states.get(guildId);
    if (!st) throw new VoiceError('NOT_IN_VOICE', 'join a channel first');
    const h = st.mixer.add(readable, opts);
    const resume = h.resume;
    h.resume = () => { resume(); if (!st.closed && !h.ended) startPlayer(st); };
    startPlayer(st);
    return h;
  }
  function startPlayer(st) {
    if (st.closed || (st.feed && !st.feed.finished && !st.feed.destroyed)) return;
    if (!st.player) {
      st.player = lib.createAudioPlayer({ behaviors: { noSubscriber: 'pause', maxMissedFrames: 250 } });
      st.player.on('error', (e) => log.warn('audio player:', e));
      // it gave up (an error, or a long stall of the process) while something still plays: go on, else Jarvis stays mute until he rejoins
      st.player.on('stateChange', (_o, n) => { if (n.status === 'idle' && !st.closed && st.mixer.busy) setTimeout(() => { if (!st.closed && st.mixer.busy) startPlayer(st); }, 200).unref?.(); });
      st.conn.subscribe?.(st.player);
    }
    st.encoder ??= createEncoder();
    const feed = new Readable({
      objectMode: true, highWaterMark: 2,
      read() {
        const pcm = st.closed ? null : st.mixer.frame();
        if (!pcm) { feed.finished = true; this.push(null); return; }
        this.push(pcm.some((b) => b !== 0) ? st.encoder.encode(pcm) : SILENCE);
      },
    });
    st.feed = feed;
    st.player.play(lib.createAudioResource(feed, { inputType: 'opus' }));
  }

  // ---------- visible sign in the nickname ----------
  /** sign(guildId, 'REC'|'LISTEN', true) -> "[REC] Jarvis". Throws when Discord refuses: then do not record or listen. */
  async function sign(guildId, tag, on) {
    const me = client.guilds.cache.get(guildId)?.members.me;
    if (!me) { if (on) throw new Error('server not available'); return; }
    if (!signs.has(guildId)) signs.set(guildId, { tags: new Set(), base: stripTags(me.nickname) });
    const s = signs.get(guildId);
    const had = s.tags.has(tag);
    if (on) s.tags.add(tag); else s.tags.delete(tag);
    try { await applySign(me, s); } catch (e) { if (on && !had) s.tags.delete(tag); throw e; } finally { if (!s.tags.size) signs.delete(guildId); }
  }
  async function applySign(me, s) {
    const tags = [...s.tags].sort().reverse().map((x) => `[${x}]`).join('');
    const want = tags ? `${tags} ${s.base ?? me.user.username}`.slice(0, 32) : s.base;
    if ((me.nickname ?? null) !== want) await me.setNickname(want);
  }
  /** After a crash an old [REC] may still be in the name. */
  async function clearSigns() {
    for (const g of client.guilds.cache.values()) {
      const me = g.members.me;
      if (me?.nickname && !signs.has(g.id) && TAGS.test(me.nickname)) await me.setNickname(stripTags(me.nickname)).catch((e) => log.warn('nickname:', e));
    }
  }

  // ---------- Discord events passed in by the core ----------
  function handleVoiceState(_old, now) {
    if (now.id !== client.user?.id) return;
    if (!now.channelId) { // a person disconnected Jarvis: stay out. (Leaving by itself removes the state first; opening again sends the same event.)
      const gone = states.get(now.guild.id);
      if (gone && _old?.channelId && Date.now() - (gone.openedAt ?? 0) > 3000) { log.info('removed from the voice channel'); close(gone, 'kicked'); }
      return;
    }
    const st = states.get(now.guild.id);
    if (!st || now.channelId === st.channelId) return;
    const from = st.channelId;
    st.channelId = now.channelId;
    log.info('moved to another voice channel');
    bus.emit('voice:moved', { guildId: st.guildId, from, to: now.channelId });
  }
  async function handleMemberUpdate(_old, m) { // somebody removed [REC]: put it back
    const s = signs.get(m.guild?.id);
    if (!s || m.id !== client.user?.id) return;
    try { await applySign(m, s); } catch (e) { log.warn('nickname:', e); bus.emit('voice:sign-lost', { guildId: m.guild.id }); }
  }
  const stop = () => { for (const st of [...states.values()]) close(st, 'left'); };

  /** Leaves at once, whoever uses the voice. The modules treat it like a kick: nothing comes back by itself. */
  const kick = (guildId) => { const st = states.get(guildId); if (!st) return false; close(st, 'kicked'); return true; };
  const duck = (guildId, ms) => states.get(guildId)?.mixer.duck(ms);
  return { join, leave, current, play, duck, kick, onUserOpus, sign, clearSigns, handleVoiceState, handleMemberUpdate, stop, stats: receiver.stats, guilds: () => [...states.keys()] };
}
