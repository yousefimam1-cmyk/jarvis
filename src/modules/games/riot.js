// Official Riot API only. Needs a key (RIOT_API_KEY).
import { getJson } from '../utility/net.js';

export function riotClient(key, { platform = 'euw1', region = 'europe', fetchFn } = {}) {
  const get = (host, path) => getJson(`https://${host}.api.riotgames.com${path}`, { headers: { 'X-Riot-Token': key }, fetchFn });
  const enc = encodeURIComponent;
  return {
    account: (name, tag) => get(region, `/riot/account/v1/accounts/by-riot-id/${enc(name)}/${enc(tag)}`),
    lol: (puuid) => get(platform, `/lol/league/v4/entries/by-puuid/${enc(puuid)}`),
    tft: (puuid) => get(platform, `/tft/league/v1/by-puuid/${enc(puuid)}`),
    async lastMatch(puuid) {
      const [id] = await get(region, `/lol/match/v5/matches/by-puuid/${enc(puuid)}/ids?count=1`);
      if (!id) return null;
      const match = await get(region, `/lol/match/v5/matches/${enc(id)}`);
      return match.info.participants.find((p) => p.puuid === puuid) ?? null;
    },
  };
}
