// ui/i18n/parts/*.json dosyalarını birleştirip ui/i18n/en.js üretir.
//   node tools/i18n-merge.mjs
// Her parça: { "exact": { "Türkçe": "English" }, "patterns": [["düzenli ifade", "yerine"]] }
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'ui', 'i18n', 'parts');
const exact = {};
const patterns = [];
const seen = new Set();
let problems = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const part = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  for (const [k, v] of Object.entries(part.exact || {})) {
    if (typeof v !== 'string' || !v.trim()) { console.warn(`${f}: boş çeviri: ${k}`); problems++; continue; }
    if (k !== k.trim()) { console.warn(`${f}: anahtarın başında/sonunda boşluk var: "${k}"`); problems++; }
    if (k in exact && exact[k] !== v) console.warn(`${f}: farklı çeviri, ilki kalıyor: "${k}" → "${exact[k]}" / "${v}"`);
    if (!(k in exact)) exact[k] = v;
  }
  for (const p of part.patterns || []) {
    const [src, to] = p;
    try { new RegExp(`^(?:${src})$`, 'su'); } catch (e) { console.warn(`${f}: geçersiz ifade ${src}: ${e.message}`); problems++; continue; }
    if (seen.has(src)) continue;
    seen.add(src);
    patterns.push([src, to]);
  }
}
// Daha belirgin (uzun) ifadeler önce denensin.
patterns.sort((a, b) => b[0].replace(/\(.*?\)/g, '').length - a[0].replace(/\(.*?\)/g, '').length);
const out = `// İngilizce sözlük: Türkçe kaynak metin → İngilizce. Elle düzenlemeyin; ui/i18n/parts/*.json
// dosyalarından \`node tools/i18n-merge.mjs\` ile üretilir (kurallar: ui/i18n.js).
export default ${JSON.stringify({ exact, patterns }, null, 1)};
`;
fs.writeFileSync(path.join(root, 'ui', 'i18n', 'en.js'), out);
console.log(`${Object.keys(exact).length} metin, ${patterns.length} kalıp${problems ? `, ${problems} sorun` : ''}`);
