// Preloaded before the bot: proves the event loop is alive.
import { writeFileSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';

if (isMainThread) {
  const beat = () => { try { writeFileSync('/tmp/heartbeat', String(Date.now())); } catch { /* healthcheck reports it */ } };
  beat();
  setInterval(beat, 15_000).unref();
}
