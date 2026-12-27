// A small calculator for typed sums. No eval: numbers, + - * / ^ % ( ) and sqrt only.
export function calc(input) {
  const s = String(input).toLowerCase().replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/(?<=\d),(?=\d{3}\b)/g, '').replace(/[×x](?=\s*[\d(.])/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^')
    .replace(/\b(?:percent of|في الميه من)\b/g, '% of').replace(/%\s*of\b/g, '/100*').replace(/\btimes\b|\bmultiplied by\b/g, '*').replace(/\bdivided by\b|\bover\b/g, '/').replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-').replace(/\bto the power of\b/g, '^').replace(/[=?]\s*$/, '');
  if (s.length > 120) return null;
  const t = s.match(/\d+(?:\.\d+)?|\.\d+|sqrt|[-+*/^%()]|\S/g) ?? []; let i = 0; let depth = 0;
  const fail = () => { throw new Error('syntax'); };
  const atom = () => {
    if (++depth > 60) fail(); const x = t[i++];
    try {
      if (x === '(') { const v = sum(); if (t[i++] !== ')') fail(); return v; }
      if (x === 'sqrt') return Math.sqrt(atom());
      if (x === '-') return -power(); if (x === '+') return power();
      if (/^[\d.]/.test(x ?? '')) return Number(x); return fail();
    } finally { depth--; }
  };
  const post = () => { let v = atom(); while (t[i] === '%') { i++; v /= 100; } return v; };
  function power() { const v = post(); if (t[i] !== '^') return v; i++; if (++depth > 60) fail(); const r = v ** power(); depth--; return r; }
  const product = () => { let v = power(); while (t[i] === '*' || t[i] === '/') { const o = t[i++]; const w = power(); v = o === '*' ? v * w : v / w; } return v; };
  function sum() { let v = product(); while (t[i] === '+' || t[i] === '-') { const o = t[i++]; const w = product(); v = o === '+' ? v + w : v - w; } return v; }
  try { const v = sum(); return i === t.length && Number.isFinite(v) ? v : null; } catch { return null; }
}
/** Easy to read and to hear: 3 decimals at most. */
export const tidy = (v) => { const a = Math.abs(v); if (a && (a < 0.001 || a >= 1e15)) return String(Number(v.toPrecision(4))); return String(Number(v.toFixed(3))); };
