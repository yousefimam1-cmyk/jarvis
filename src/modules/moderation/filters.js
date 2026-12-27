// Pure text checks. Nothing here stores or logs message text.
const AR_MARKS = /[\u064B-\u065F\u0670\u0640\u200B-\u200F\u2066-\u2069]/g;
export const normalize = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(AR_MARKS, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/(\p{L})\1{2,}/gu, '$1');
const PREFIX = /^(?:و|ف|ب)?(?:يا|ال|لل)?/;
/** Whole-word match, tolerant of Arabic spelling variants, tashkeel, stretched letters and the usual prefixes. */
export function badWord(text, words) {
  if (!words?.length) return null;
  const tokens = normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const forms = new Set(tokens.flatMap((t) => [t, t.replace(PREFIX, '')]));
  return words.find((w) => forms.has(normalize(w))) ?? null;
}
const OFFICIAL = ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.gift', 'discord.media', 'discord.js.org',
  'steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'roblox.com', 'epicgames.com', 'riotgames.com', 'leagueoflegends.com'];
const TYPO = /(dlscord|disc0rd|discrod|dicsord|discorcl|d1scord|steamcomunity|steamcommunlty|steancommunity|stearncommunity|steamconmunity|rob1ox|robiox)/;
const BRAND = /(discord|steam|roblox|epicgames|riotgames)/;
const LURE = /(nitro|gift|free|airdrop|claim|promo)/;
const under = (host, d) => host === d || host.endsWith(`.${d}`);
export function links(text) {
  return (String(text).match(/https?:\/\/[^\s<>()|]+/gi) || []).map((u) => {
    try { const x = new URL(u); return { url: u.toLowerCase(), host: x.hostname.toLowerCase().replace(/\.$/, '') }; } catch { return null; }
  }).filter(Boolean);
}
export function phishing(text, blocked = []) {
  return links(text).some(({ url, host }) => {
    if (blocked.some((d) => under(host, d))) return true;
    if (OFFICIAL.some((d) => under(host, d))) return false;
    return TYPO.test(host) || host.split('.').some((p) => p.startsWith('xn--') && BRAND.test(url)) || (BRAND.test(host) && LURE.test(url));
  });
}
export const inviteCode = (text) => /(?:discord\.gg|discord(?:app)?\.com\/invite)\/([\w-]+)/i.exec(String(text))?.[1] ?? null;
export const hasIp = (text) => /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/.test(String(text));
