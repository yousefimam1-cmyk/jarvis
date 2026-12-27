// Stations checked by hand (26 Dec 2026: all played). All are streams that the station offers to the public.
// quran: true -> no sound filters. hls is only allowed here, never for links from people.
export const STATIONS = [
  { id: 'quran', name: 'إذاعة القرآن الكريم من القاهرة', en: 'Holy Quran Radio Cairo', url: 'https://stream.radiojar.com/8s5u5tpdtwzuv', quran: true, alias: ['قران', 'القران الكريم', 'quran', 'koran', 'اذاعة القران'] },
  { id: 'mixfm', name: 'ميكس إف إم مصر', en: 'Mix FM Egypt', url: 'https://streaming.peamux.com/listen/mixfmegypt/live', page: 'https://www.mixfmegypt.com/', alias: ['mix fm', 'ميكس', 'ميكس اف ام', '87.8'] },
  { id: '9090', name: 'راديو 9090', en: 'Radio 9090', url: 'https://9090streaming.mobtada.com/9090FMEGYPT', page: 'https://www.9090.fm/', alias: ['9090', 'تسعين تسعين', '90 90'] },
  { id: 'hits', name: 'راديو هيتس 88.2', en: 'Radio Hits 88.2 Cairo', url: 'https://radiohits882.radioca.st/;', page: 'http://radiohits882.com/', alias: ['radio hits', 'هيتس', '88.2'] },
  { id: 'sotak', name: 'راديو صوتك', en: 'Radio Sotak', url: 'https://radio.radiosotak.com/sotak_128', page: 'https://radio.radiosotak.com/', alias: ['sotak', 'صوتك'] },
  { id: 'mbcfm', name: 'إم بي سي إف إم', en: 'MBC FM', url: 'https://radio-mbcfm.mbc.net/radio-mbcfm_1.m3u8', hls: true, page: 'https://mbcmood.com/en', alias: ['mbc', 'mbc fm', 'ام بي سي'] },
  { id: 'alarabiya', name: 'العربية إف إم', en: 'Al Arabiya FM', url: 'https://fm.alarabiya.net/fm/myStream/playlist.m3u8', hls: true, page: 'https://www.alarabiya.net/ar/fm', alias: ['العربية', 'alarabiya', 'arabiya'] },
  { id: 'lofi', name: 'لوفاي هادي', en: 'Lofi Beats (laut.fm)', url: 'https://lofi-beats.stream.laut.fm/lofi-beats', page: 'https://laut.fm/lofi-beats', alias: ['lofi', 'lo-fi', 'لوفاي', 'لو فاي', 'مذاكرة', 'study'] },
  { id: 'plaza', name: 'نايت ويف بلازا', en: 'Nightwave Plaza', url: 'https://radio.plaza.one/mp3', page: 'https://plaza.one/', alias: ['vaporwave', 'plaza', 'nightwave'] },
];
/** Stations that asked not to be linked. SomaFM: somafm.com/linktous */
export const BLOCKED_STATIONS = /(^|\.)somafm\.com$/i;
