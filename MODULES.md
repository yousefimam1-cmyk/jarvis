# Adding a module to Jarvis
1. Make `src/modules/<name>/index.js` with a default export. The folder name must equal `name`. It is found by itself.
2. Declare what it needs: `intents`, `permissions` (they go into the invite link), `env` (names of keys in .env).
3. Add `commands` (slash) and `actions` (what the assistant and voice commands can call). Levels: everyone, mod, owner. Dangerous actions: `danger: 'confirm'`.
4. Texts go into `strings.ar` and `strings.en`; use `ctx.t(key, vars, interaction.locale)`.
5. Store data with `ctx.db` (tables start with the module name). If you store anything about people, add `forget(userId, ctx)`.
6. Extra npm packages: exact versions in `deps.json`, then `node scripts/merge-deps.js && npm install && npm audit`.
7. Write `<name>.test.js` with `createTestBot` from `src/core/testkit.js`, then run `npm test` and `npm run check`.
8. Switch it off with `"modules": { "<name>": { "enabled": false } }` in config.json.

Every field and helper: `src/core/READY.md`. Smallest example:
```js
import { SlashCommandBuilder } from 'discord.js';
export default {
  name: 'hello', strings: { ar: { hi: 'أهلا {who}' }, en: { hi: 'Hi {who}' } },
  commands: [{ data: new SlashCommandBuilder().setName('hello').setDescription('أهلا · Hello'), level: 'everyone',
    run: (i, ctx) => i.reply(ctx.t('hi', { who: i.member.displayName }, i.locale)) }],
};
```
Sound: `ctx.voice.join/play/onUserOpus`. Hearing people always needs their own yes (`ctx.consent`) and `ctx.voice.sign`.
