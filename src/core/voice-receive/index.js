// The ONLY place that knows how received voice is decrypted. Everything else sees plain Opus packets.
//
// Interface, for a replacement (e.g. one fed by a separate process):
//   createReceiver({ log }) -> {
//     attach(connection, { wants(userId) -> bool, onPacket(userId, opus, tMs, {sequence,timestamp,ssrc}), onStuck() }) -> detach(),
//     stats() -> { users: { [userId]: {packets, failed, lostInTransit, plain} }, unknownSsrc, recoveries } }
//   Rule: a packet of a person for whom wants() is false is dropped before decryption.
//
// Written for @discordjs/voice 0.19.2 + @snazzah/davey 0.1.12, using their internals, so those versions are pinned.
// It works around, without patching node_modules:
//   #11653 decryption never recovers after joining an occupied channel (transition id 0 is treated as "no transition")
//   #11653 failures counted per session, not per person   |  #11419 one bad packet destroys the whole stream
//   #11581 stuck in "signalling" when the server update arrives before the state update
//   main branch: undecryptable DAVE frames passed on as if they were sound
import { performance } from 'node:perf_hooks';
import { SILENCE } from '../opus.js';

const AUDIO = 0;                 // Davey.MediaType.AUDIO
const TOLERANCE = 36;            // failed packets in a row from one person before new keys are requested (0.7 s)
const RECOVER_EVERY = 8_000;     // ms between two key requests
const STUCK_AFTER = 3;           // key requests without one good packet: ask for a full reconnect
const PLAIN_GRACE = 10_000;      // unencrypted sound is accepted only this long after a key change

export const isDaveFrame = (p) => p.length > 14 && p[p.length - 1] === 0xfa && p[p.length - 2] === 0xfa;

export function createReceiver({ log = { debug() {}, warn() {} }, now = () => performance.now() } = {}) {
  const users = new Map();
  const total = { unknownSsrc: 0, recoveries: 0 };
  const stat = (id) => {
    let u = users.get(id);
    if (!u) users.set(id, u = { packets: 0, failed: 0, lostInTransit: 0, plain: 0, inRow: 0, seq: null, ssrc: null });
    return u;
  };

  function attach(conn, { wants, onPacket, onStuck }) {
    const receiver = conn.receiver;
    if (typeof receiver?.decrypt !== 'function' || !receiver.ssrcMap) throw new Error('this @discordjs/voice version is not supported by src/core/voice-receive');
    let live = true;
    let tries = 0;
    let lastRecover = -Infinity;
    let daveSeen = null;         // the current DAVE object and when its keys last changed
    let keysAt = now();
    let keyMark = '';
    let guessAt = 0;

    // #11581: finish the connection if both packets arrived in the "wrong" order
    if (typeof conn.addStatePacket === 'function') {
      const original = conn.addStatePacket;
      conn.addStatePacket = function (p) {
        original.call(this, p);
        if (p.channel_id && this.state.status === 'signalling' && this.packets?.server) this.configureNetworking();
      };
    }

    const net = () => (conn.state.status === 'ready' ? conn.state.networking?.state : null);

    function transport(msg) {    // the outer layer (client <-> Discord server)
      const c = receiver.connectionData;
      if (!c?.encryptionMode || !c.nonceBuffer || !c.secretKey) return null;
      let p = receiver.decrypt(msg, c.encryptionMode, c.nonceBuffer, c.secretKey);
      if (!p?.length) return null;
      if (msg[0] & 0x20) { const pad = p[p.length - 1]; if (pad <= p.length) p = p.subarray(0, p.length - pad); }
      if (msg[0] & 0x10) p = p.subarray(4 * msg.readUInt16BE(12 + 4 * (msg[0] & 0x0f) + 2));
      return p;
    }

    /** End-to-end layer. Returns the Opus packet or null. */
    function endToEnd(dave, userId, p, u, t) {
      if (p.equals(SILENCE)) return p;               // sent unencrypted by design
      const encrypted = isDaveFrame(p);
      const session = dave?.session;
      if (!session || dave.protocolVersion === 0) return encrypted ? null : p;
      if (session.ready) {
        try {
          const out = session.decrypt(userId, AUDIO, p);
          if (out?.length) { u.inRow = 0; tries = 0; return out; }
        } catch { /* handled below */ }
      }
      if (!encrypted && t - keysAt < PLAIN_GRACE) { u.plain++; return p; }
      u.inRow++;
      recover(dave, u, t);
      return null;
    }

    function recover(dave, u, t) {
      const moving = dave.reinitializing || (dave.pendingTransitions?.size ?? 0) > 0;
      if (u.inRow <= TOLERANCE * (moving ? 6 : 1) || t - lastRecover < RECOVER_EVERY) return;
      lastRecover = t;
      u.inRow = 0;
      if (++tries > STUCK_AFTER) { tries = 0; log.warn('voice still cannot be decrypted, reconnecting'); onStuck?.(); return; }
      total.recoveries++;
      log.warn(`voice cannot be decrypted, asking for new keys (${tries})`);
      try { dave.reinitializing = false; dave.recoverFromInvalidTransition(dave.lastTransitionId ?? 0); } catch (e) { log.warn('new keys:', e); }
    }

    /** Unknown SSRC (Discord did not say who it is): only a person's own key can open their packet, so a success proves who it is. */
    function identify(dave, ssrc, p, t) {
      if (!dave?.session?.ready || dave.protocolVersion === 0 || !isDaveFrame(p) || t < guessAt) return null;
      const known = new Set([...receiver.ssrcMap.map.values()].map((x) => x.userId));
      for (const id of dave.session.getUserIds()) {
        if (known.has(id) || !wants(id)) continue;
        try {
          const out = dave.session.decrypt(id, AUDIO, p);
          if (out?.length) { receiver.ssrcMap.update({ userId: id, audioSSRC: ssrc }); return { userId: id, out }; }
        } catch { /* not this person */ }
      }
      guessAt = t + 200;
      return null;
    }

    function onUdp(msg) {
      if (!live || msg.length <= 12 || (msg[0] >> 6) !== 2 || (msg[1] & 0x7f) !== 120) return;
      const ssrc = msg.readUInt32BE(8);
      let userId = receiver.ssrcMap.get(ssrc)?.userId;
      if (userId && !wants(userId)) return;
      const t = now();
      const dave = net()?.dave;
      const mark = `${dave?.lastTransitionId}/${dave?.protocolVersion}/${dave?.session?.epoch}`;
      if (dave !== daveSeen || mark !== keyMark) { daveSeen = dave; keyMark = mark; keysAt = t; }
      let p = null;
      try { p = transport(msg); } catch { /* damaged or foreign packet */ }
      let opus = null;
      if (!userId) {
        total.unknownSsrc++;
        const hit = p && identify(dave, ssrc, p, t);
        if (!hit) return;
        userId = hit.userId;
        opus = hit.out;
      }
      const u = stat(userId);
      const sequence = msg.readUInt16BE(2);
      if (u.ssrc === ssrc && u.seq !== null) {
        const d = (sequence - u.seq) & 0xffff;
        if (d > 1 && d < 3000) u.lostInTransit += d - 1;
      }
      u.ssrc = ssrc;
      u.seq = sequence;
      opus ??= p?.length ? endToEnd(dave, userId, p, u, t) : null;
      if (!opus) { u.failed++; return; }
      u.packets++;
      onPacket(userId, opus, t, { sequence, timestamp: msg.readUInt32BE(4), ssrc });
    }
    // Set before the UDP socket exists: the library then attaches this function instead of its own.
    receiver.onUdpMessage = onUdp;
    return () => { live = false; };
  }

  return {
    attach,
    stats: () => ({
      users: Object.fromEntries([...users].map(([id, { packets, failed, lostInTransit, plain }]) => [id, { packets, failed, lostInTransit, plain }])),
      ...total,
    }),
  };
}
