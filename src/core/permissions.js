import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';

export const LEVELS = ['everyone', 'mod', 'owner'];

export function createCan(config) {
  return function can(member, level = 'everyone') {
    if (!LEVELS.includes(level)) return false;   // an unknown level is refused, never allowed
    if (level === 'everyone') return true;
    if (!member?.guild || member.user?.bot) return false;
    if (member.id === member.guild.ownerId || config.owner_ids.includes(member.id)) return true;
    if (level === 'owner') return false;
    if (config.mod_role_ids.some((r) => member.roles?.cache?.has(r))) return true;
    return Boolean(member.permissions?.has?.(P.ManageGuild) || member.permissions?.has?.(P.ModerateMembers));
  };
}

/** Invite link with exactly the permissions the enabled modules declared. */
export function inviteUrl(clientId, modules) {
  const bits = new PermissionsBitField([P.ViewChannel, P.SendMessages, ...modules.flatMap((m) => m.permissions ?? [])]);
  if (bits.has(P.Administrator, false)) bits.remove(P.Administrator);
  const q = new URLSearchParams({ client_id: clientId, permissions: bits.bitfield.toString(), scope: 'bot applications.commands' });
  return `https://discord.com/oauth2/authorize?${q}`;
}
