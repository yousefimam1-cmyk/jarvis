// Shared set-up for the server modules' tests, on top of the core test kit.
import { PermissionsBitField } from 'discord.js';
import { createTestBot, fakeChannel, fakeMember } from '../../core/testkit.js';

export async function setup(modules, opts = {}) {
  const bot = await createTestBot({ modules, ...opts });
  bot.owner.permissions = new PermissionsBitField(PermissionsBitField.All); // as discord.js reports for the owner
  bot.me.roles.highest = { position: 100 };
  bot.mod.roles.highest = { position: 50 };
  bot.voiceRoom = (name) => fakeChannel(bot.guild, { name, type: 2 });
  bot.textRoom = (name) => fakeChannel(bot.guild, { name, type: 0 });
  bot.person = (name, o) => fakeMember(bot.guild, { name, ...o });
  return bot;
}
