// Arabic / short names of artists that sound-matching alone does not catch. Names only (from jarvis/music-taste.md).
import { norm } from './text.js';
const A = {
  'lege cy': ['ليجي سي', 'ليجيسي', 'legecy'], tul8te: ['توليت', 'تولتي', 'tulete', 'toolate'], 'ziad zaza': ['زياد ظاظا', 'ظاظا', 'zaza'], 'marwan moussa': ['مروان موسى'], 'marwan pablo': ['مروان بابلو', 'بابلو'],
  'young giza': ['يونج جيزا', 'يانج جيزا'], 'donia wael': ['دنيا وائل'], shahyn: ['شاهين', 'shaheen'], mousv: ['موسف'], turk: ['تورك', 'ترك'],
  yeat: ['ييت', 'يييت'], 'juice wrld': ['جوس ورلد', 'جوس', 'juice world'], 'lil uzi vert': ['ليل يوزي', 'يوزي', 'uzi'], 'playboi carti': ['كارتي', 'بلاي بوي كارتي', 'carti'], xxxtentacion: ['اكس اكس اكس', 'xxx', 'triple x'],
  'post malone': ['بوست مالون', 'posty'], 'travis scott': ['ترافيس سكوت', 'ترافيس'], 'lil yachty': ['ليل ياتي', 'yachty'], 'billie eilish': ['بيلي ايليش'], 'porter robinson': ['بورتر روبنسون'], eminem: ['ايمينيم', 'امينيم'], drake: ['دريك'], future: ['فيوتشر'], cochise: ['كوتشيز', 'كوتشيس'],
};
const MAP = Object.entries(A).flatMap(([to, l]) => l.map((x) => [norm(x), to])).sort((a, b) => b[0].length - a[0].length);
/** "يوزي ف.ف" -> "lil uzi vert ف ف". Leaves a query alone when the full name is already there. */
export function expand(q) {
  const n = ` ${norm(q)} `;
  for (const [from, to] of MAP) if (n.includes(` ${from} `) && !n.includes(` ${to} `)) return n.replace(` ${from} `, ` ${to} `).trim();
  return q;
}
