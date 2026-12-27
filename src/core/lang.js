// Jarvis's own language choice per server and person (Discord has no Arabic locale). The utility module fills it in.
const prefs = { lang: () => null, alias: () => null };
export const setPrefs = (p) => Object.assign(prefs, p);
export const resetPrefs = () => setPrefs({ lang: () => null, alias: () => null });
let fallback = 'ar';
export const setDefaultLang = (l) => { fallback = l === 'en' ? 'en' : 'ar'; };
/** 'ar' | 'en' */
export const langOf = (guildId, userId) => { const l = prefs.lang(guildId, userId); return l === 'en' || l === 'ar' ? l : fallback; };
export const aliasOf = (guildId, kind, name) => prefs.alias(guildId, kind, name);
