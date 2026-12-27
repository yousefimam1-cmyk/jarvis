// Healthy = heartbeat younger than 60 s. It does not prove the Discord connection is up.
import { statSync } from 'node:fs';
try {
  process.exit(Date.now() - statSync('/tmp/heartbeat').mtimeMs < 60_000 ? 0 : 1);
} catch {
  process.exit(1);
}
