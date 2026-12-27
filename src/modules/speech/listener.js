// One person's sound -> "was I called?" -> the command. Sound lives in memory only while that person talks, and is dropped at once if nobody called Jarvis.
import { createDecoder } from '../../core/opus.js';

/** 48 kHz stereo s16le -> 16 kHz mono s16le */
export function to16k(b) {
  const n = Math.floor(b.length / 12); const o = Buffer.allocUnsafe(n * 2);
  for (let i = 0; i < n; i++) { const p = i * 12; const s = b.readInt16LE(p) + b.readInt16LE(p + 2) + b.readInt16LE(p + 4) + b.readInt16LE(p + 6) + b.readInt16LE(p + 8) + b.readInt16LE(p + 10); o.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s / 6))), i * 2); }
  return o;
}
const SEC = 32000;                                                     // bytes per second at 16 kHz

/**
 * arm(user, ms, alone): the next sentence needs no name. alone = only because of a wake without a command. onAlone(user, pcm) gets the sound of such a wake: was it really the name?
 * open(user, at): this person said the name at that time: for windowMs none of their sentences needs it. They may be meant for somebody else, so onCommand gets {open: true}.
 * keep(user): this person chose "always": the whole sentence is kept, and onMissed(user, pcm) gets it when the wake word model heard no name.
 * opts: gapMs (silence that ends a sentence), maxMs, armedMs (after "Jarvis?" alone), feed(user, pcm), reset(user), onWake(user), onCommand(user, pcm, {afterWake, called, armed, alone, open, inWindow, at})
 */
export function createListener({ gapMs = 700, maxMs = 12_000, armedMs = 7000, graceMs = 600, windowMs = 0, maxUsers = 12, feed, reset, onWake, onCommand, onTalk, keep, onMissed, onAlone, decoder = createDecoder, now = Date.now }) {
  const people = new Map(); let heard = { bytes: 0, peak: 0 };
  function get(user) {
    let p = people.get(user);
    if (!p) { if (people.size >= maxUsers) return null; p = { dec: decoder(), parts: [], bytes: 0, base: 0, wakeAt: -1, armed: 0, window: 0, pend: [], pendBytes: 0, timer: null }; people.set(user, p); }
    return p;
  }
  const isArmed = (p) => p.forMe || p.armed > now();                   // the time to answer counts until the person starts, not until they finish
  const inWindow = (p) => !p.skip && (p.inWin || p.window > now());    // the same for the minute after the name
  const mine = (p) => isArmed(p) || inWindow(p);
  const openWindow = (p, at) => { if (windowMs > 0) p.window = Math.max(p.window, at + windowMs); };
  const flush = (user, p) => { if (p.pendBytes) { feed(user, Buffer.concat(p.pend)); p.pend = []; p.pendBytes = 0; } };
  function packet(user, opus) {
    const p = get(user); if (!p || !opus?.length) return;
    let pcm; try { pcm = to16k(p.dec.decode(opus)); } catch { return; }
    if (p.closed) return;
    if (p.armed > now()) p.forMe = true;
    if (p.window > now()) p.inWin = true;
    // talking again before the last sentence was let go: it goes on. (Dropping it here would cut the start of "Jarvis".)
    if (p.waiting) { p.waiting = false; clearTimeout(p.grace); p.pad = (p.pad ?? 0) + SEC * 0.5; } // the silence that end() added
    let e = 0; for (let i = 0; i + 1 < pcm.length; i += 16) e += pcm.readInt16LE(i) ** 2;
    const loud = Math.sqrt(e / Math.max(1, pcm.length / 16)); heard.bytes += pcm.length; heard.peak = Math.max(heard.peak, Math.round(loud));
    p.loud = loud > 500 ? Math.min(8, (p.loud ?? 0) + 1) : Math.max(0, (p.loud ?? 0) - 1); if (p.loud >= 4) onTalk?.(user);
    if (loud > 300) p.voiced = (p.voiced ?? 0) + pcm.length;
    p.parts.push(pcm); p.bytes += pcm.length; p.pend.push(pcm); p.pendBytes += pcm.length;
    if (p.pendBytes >= SEC * 0.16) flush(user, p);
    // nobody called: keep only the last 3 seconds
    if (p.wakeAt < 0 && !mine(p) && !keep?.(user)) while (p.bytes > SEC * 3 && p.parts.length > 1) { const n = p.parts.shift().length; p.bytes -= n; p.base += n; }
    clearTimeout(p.timer); p.timer = setTimeout(() => end(user), gapMs); p.timer.unref?.();
    if (p.bytes < SEC * maxMs / 1000) return;
    if (p.wakeAt >= 0 || mine(p)) { end(user); return; }
    // keep(), and still talking: look at this part and go on. end() here would add silence at every packet until the wake word engine drowns.
    const part = Buffer.concat(p.parts), voiced = p.voiced ?? 0; p.base += p.bytes; p.parts = []; p.bytes = 0; p.voiced = 0;
    if (!p.teach && voiced >= SEC * 0.3) onMissed?.(user, part);
  }
  /** Called when the wake word model heard "Jarvis" in this person's sound. */
  function wake(user, atSamples) {
    const p = people.get(user); if (!p) return;
    if (p.wakeAt < 0) { p.wakeAt = Number.isFinite(atSamples) ? Math.min(p.base + p.bytes, Math.max(0, atSamples * 2 - (p.pad ?? 0))) : p.base + p.bytes; onWake?.(user);
      while (p.parts.length > 1 && p.base + p.parts[0].length < p.wakeAt - SEC * 3) { const n = p.parts.shift().length; p.bytes -= n; p.base += n; } } // keep(): what was said long before the name goes
    if (p.waiting) finish(user, p);
  }
  function end(user) {
    const p = people.get(user); if (!p) return;
    clearTimeout(p.timer); p.pend.push(Buffer.alloc(SEC * 0.5)); p.pendBytes += SEC * 0.5; flush(user, p);   // silence pushes the last word through the wake model
    if (p.wakeAt >= 0 || mine(p)) { finish(user, p); return; }
    p.waiting = true;                                                  // the model may still answer for the last word
    clearTimeout(p.grace); p.grace = setTimeout(() => { if (p.waiting) finish(user, p); }, graceMs); p.grace.unref?.();
  }
  function finish(user, p) {
    const all = Buffer.concat(p.parts); const at = p.wakeAt < 0 ? -1 : Math.max(0, p.wakeAt - p.base); const armed = isArmed(p), win = inWindow(p); const open = win && !armed && at < 0, alone = armed && Boolean(p.alone); const voiced = p.voiced ?? 0; p.voiced = 0;
    p.parts = []; p.bytes = 0; p.base = 0; p.pad = 0; p.wakeAt = -1; p.waiting = false; p.armed = 0; p.forMe = false; p.inWin = false; p.skip = false; p.alone = false; clearTimeout(p.grace); reset?.(user);
    if (p.teach) { if (all.length >= SEC * 0.25 && all.length <= SEC * 2.6) p.teach(all); return; } // /teach: these are examples of the name
    if (at < 0 && !armed && !win && keep?.(user) && voiced >= SEC * 0.3) { onMissed?.(user, all); return; }
    if (at < 0 && !armed && !win) return;                              // not for Jarvis: gone
    if (open && voiced < SEC * 0.3) return;                            // a click or a breath
    const more = { armed, alone, inWindow: win, at: now(), ...(open && { open }) };
    const tail = all.length - at;                                      // sound after the name was heard; the model hears it a little late
    const after = at < 0 ? all : all.subarray(Math.max(0, at - (at % 2) - SEC));     // one second before: the name is removed from the text later
    if (at >= 0 && tail < SEC * 0.5) {
      if (all.length < SEC * 1.7) { p.armed = now() + armedMs; p.alone = true; onAlone?.(user, all); return; }      // only "Jarvis?": the next sentence is the command
      onCommand(user, all, { afterWake: false, called: true, ...more }); return;              // "... ya Jarvis" at the end
    }
    onCommand(user, after, { afterWake: at >= 0, ...more });
  }
  function drop(user) { const p = people.get(user); if (!p) return; p.closed = true; clearTimeout(p.timer); clearTimeout(p.grace); p.parts = []; p.pend = []; people.delete(user); reset?.(user); try { p.dec.close(); } catch { /* already closed */ } }
  return { teach: (user, fn) => { const p = get(user); if (p) p.teach = fn; return Boolean(p); }, heard: () => { const h = { seconds: Math.round(heard.bytes / SEC), peak: heard.peak }; heard = { bytes: 0, peak: 0 }; return h; }, packet, wake, drop, stop: () => { for (const u of [...people.keys()]) drop(u); }, open: (user, at = now()) => { const p = people.get(user); if (p) openWindow(p, at); }, arm: (user, ms = armedMs, alone = false) => { const p = get(user); if (p) { p.armed = now() + ms; p.alone = alone; if (ms <= 0) { if (p.forMe) p.skip = true; p.forMe = false; } } }, size: () => people.size, held: () => [...people.values()].reduce((a, p) => a + p.bytes, 0) };
}
