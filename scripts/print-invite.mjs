// Prints the invite link for an application id, without logging in.  node scripts/print-invite.mjs <application id>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PermissionsBitField } from 'discord.js';
import { loadConfig } from '../src/core/config.js';
import { discover } from '../src/core/loader.js';
import { createLogger } from '../src/core/log.js';
import { inviteUrl } from '../src/core/permissions.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const found = await discover(path.join(ROOT, 'src', 'modules'), { config: loadConfig(ROOT), log: createLogger('invite') });
const url = inviteUrl(process.argv[2] ?? 'APP_ID', found.map((m) => m.def ?? m));
console.log(url);
console.log(new PermissionsBitField(BigInt(new URL(url).searchParams.get('permissions'))).toArray().join(', '));
process.exit(0);
