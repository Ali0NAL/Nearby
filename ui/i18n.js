// Arayüz dili. Kaynak dil Türkçe: arayüz metinleri kodda Türkçe yazılır, İngilizce sözlük
// (ui/i18n/en.js) Türkçe metni anahtar olarak kullanır. Böylece her metni ayrı ayrı sarmalamak
// gerekmez: sayfadaki metin düğümleri ve title / placeholder / aria-label / alt öznitelikleri
// eklendikleri anda (MutationObserver) çevrilir.
//
// Eşleşme kuralları (sözlük yazarken önemli):
// - Metin düğümünün baştaki/sondaki boşluk atılmış hâli `exact` içinde birebir aranır.
// - Bulunamazsa `patterns` sırayla denenir: [düzenli ifade kaynağı, yerine konacak metin]. İfade
//   tüm metne uyar (^…$ kendiliğinden eklenir); $1, $2… yakalanan parçalardır.
// - `translate="no"` taşıyan öğelerin (ör. mesaj balonları, kişi adları) içi hiç çevrilmez.
// - Kodun DOM dışında kullandığı metinler (bildirim başlığı, pencere adı…) için `t()` vardır.

import EN from './i18n/en.js';

const KEY = 'nearby.lang';

/** Kullanıcının seçimi: 'auto' | 'tr' | 'en'. */
export function langChoice() {
  try { return localStorage.getItem(KEY) || 'auto'; } catch { return 'auto'; }
}
export function setLangChoice(v) {
  try { localStorage.setItem(KEY, v); } catch { /* yalnızca bu oturum */ }
}
function detect() {
  const c = langChoice();
  if (c === 'tr' || c === 'en') return c;
  const sys = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
  return /^tr\b/i.test(sys) ? 'tr' : 'en';
}

export const LANG = detect();
/** Tarih/sayı biçimleri için. */
export const LOCALE = LANG === 'tr' ? 'tr-TR' : 'en-US';

const exact = new Map(Object.entries(EN.exact || {}));
const patterns = (EN.patterns || []).map(([src, to]) => [new RegExp(`^(?:${src})$`, 'su'), to]);

function lookup(s) {
  const hit = exact.get(s);
  if (hit !== undefined) return hit;
  for (const [re, to] of patterns) {
    if (re.test(s)) return s.replace(re, to);
  }
  return null;
}

/** Metni seçili dile çevirir (Türkçe seçiliyse ya da karşılığı yoksa aynen döner). */
export function t(s) {
  if (LANG === 'tr' || s == null) return s;
  const str = String(s);
  const core = str.trim();
  if (!core) return str;
  const tr = lookup(core);
  if (tr == null) return str;
  const lead = str.slice(0, str.indexOf(core[0]));
  const trail = str.slice(lead.length + core.length);
  return lead + tr + trail;
}

const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-tip'];
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE']);

// attr: öğenin kendi öznitelikleri için soruluyorsa. Yazı kutusunun içeriği kullanıcınındır ama
// placeholder/title gibi öznitelikleri arayüz metnidir.
function skipped(el, attr = false) {
  for (let e = el; e; e = e.parentElement) {
    if (e.getAttribute?.('translate') === 'no') return true;
    if (SKIP_TAGS.has(e.tagName) && !(attr && e === el && e.tagName === 'TEXTAREA')) return true;
  }
  return false;
}

function fixText(node) {
  const v = node.nodeValue;
  if (!v || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(v)) return;
  const out = t(v);
  if (out !== v) node.nodeValue = out;
}
function fixAttrs(el) {
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v) {
      const out = t(v);
      if (out !== v) el.setAttribute(a, out);
    }
  }
  // Düğme/input değerleri (ör. <input type="button" value="…">) de metindir.
  if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.value) {
    const out = t(el.value);
    if (out !== el.value) el.value = out;
  }
}

/** Bir alt ağacı çevirir. */
export function translateTree(root) {
  if (LANG === 'tr' || !root) return;
  if (root.nodeType === Node.TEXT_NODE) {
    if (!skipped(root.parentElement)) fixText(root);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (root.nodeType === Node.ELEMENT_NODE) {
    if (!skipped(root, true)) fixAttrs(root);
    if (skipped(root)) return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        if (n.tagName === 'TEXTAREA' && n.getAttribute('translate') !== 'no') fixAttrs(n);
        return SKIP_TAGS.has(n.tagName) || n.getAttribute('translate') === 'no'
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) fixText(n); else fixAttrs(n);
  }
}

/** Sayfanın tamamını çevirir ve sonradan eklenen/değişen her şeyi izler. */
export function startI18n(root = document.body) {
  document.documentElement.lang = LANG;
  if (LANG === 'tr') return;
  document.title = t(document.title);
  translateTree(root);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(translateTree);
      else if (m.type === 'characterData') {
        if (!skipped(m.target.parentElement)) fixText(m.target);
      } else if (m.type === 'attributes' && !skipped(m.target, true)) {
        const v = m.target.getAttribute(m.attributeName);
        if (v) {
          const out = t(v);
          if (out !== v) m.target.setAttribute(m.attributeName, out);
        }
      }
    }
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
