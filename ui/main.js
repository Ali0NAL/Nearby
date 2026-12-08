// Nearby arayüzü — derleme adımı gerektirmeyen düz JavaScript.
// Tauri içinde `window.__TAURI__` kullanılır; tarayıcıda açılırsa örnek verilerle önizleme modu çalışır.

import { workAvatarSvg, WORK_AVATARS } from './workavatars.js';
import { startI18n, t, LANG, LOCALE, langChoice, setLangChoice } from './i18n.js';

// Arayüz Türkçe yazılır; İngilizce seçiliyse metinler ekrana çıkarken çevrilir (ui/i18n.js).
startI18n();

const T = window.__TAURI__;
// macOS'ta kısayollar ⌘ ile gösterilir, dosya yöneticisinin adı Finder'dır.
const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent || '');
const IS_LINUX = /Linux/i.test(navigator.platform || '') && !/Android/i.test(navigator.userAgent || '');
const K = (s) => IS_MAC
  ? s.replace(/Ctrl\+Shift\+PrtSc/g, '⌘⇧2').replace(/Ctrl\+Shift\+/g, '⌘⇧').replace(/Ctrl\+/g, '⌘')
  : s;
const FM_DE = IS_MAC ? "Finder'da" : "Gezgin'de";
// index.html'deki sabit metinleri Mac'e uyarlar (Ctrl → ⌘, Gezgin → Finder).
function macifyStatic(root = document.body) {
  if (!IS_MAC || !root) return;
  const fix = (s) => K(s).replace(/Gezgin'den/g, "Finder'dan").replace(/Gezgin'de/g, "Finder'da").replace(/Gezgin/g, 'Finder');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/Ctrl\+|Gezgin/.test(n.nodeValue)) n.nodeValue = fix(n.nodeValue);
  }
  root.querySelectorAll('[title]').forEach((el) => {
    if (/Ctrl\+|Gezgin/.test(el.title)) el.title = fix(el.title);
  });
}
macifyStatic();
const api = T ? {
  invoke: (cmd, args) => T.core.invoke(cmd, args),
  invokeRaw: (cmd, body, headers) => T.core.invoke(cmd, body, { headers }),
  listen: (ev, cb) => T.event.listen(ev, cb),
  onDragDrop: (cb) => T.webview.getCurrentWebview().onDragDropEvent(cb),
  pick: (opts) => {
    // Yerel dosya seçici penceresi DOM dışında; başlığı ve filtre adları burada çevrilir.
    opts = { ...opts };
    if (opts.title) opts.title = t(opts.title);
    if (opts.filters) opts.filters = opts.filters.map((f) => ({ ...f, name: t(f.name) }));
    return T.dialog ? T.dialog.open(opts) : T.core.invoke('plugin:dialog|open', { options: opts });
  },
} : createPreviewApi();

const state = {
  device: null,
  ips: [],
  settings: null,
  peers: [],
  transfers: new Map(),
  incoming: [],
  dragPaths: null,
  // Mesajlaşma: sohbetler cihazın sertifika parmak izine göre tutulur.
  chats: new Map(),      // parmak izi → { fingerprint, name, unread, last }
  history: new Map(),    // parmak izi → mesaj dizisi (açılınca yüklenir)
  openChat: null,        // açık sohbetin parmak izi
  tab: 'transfers',
  avatars: new Map(),    // parmak izi → data URL
  shares: [],            // ortak klasör özetleri
  openShare: null,       // açık ortak klasör kimliği
  shareFiles: [],
  polls: [],             // oylamalar
  openPoll: null,        // açık oylama kimliği
};

// ───────────────────────────── Yardımcılar ─────────────────────────────

// Tüm sohbetlerde arama durumu (Mesajlar sekmesi).
const gsearch = { q: '', timer: 0, seq: 0 };
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf1 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${(n < 10 && i > 0 ? nf1 : nf0).format(n)} ${u[i]}`;
}
const EN = LANG === 'en';
const fmtSpeed = (bps) => `${fmtBytes(bps)}/${EN ? 's' : 'sn'}`;
function fmtEta(sec) {
  if (!isFinite(sec) || sec < 0) return '';
  const [s, m, h] = EN ? ['s', 'min', 'h'] : ['sn', 'dk', 'sa'];
  if (sec < 60) return `${Math.max(1, Math.round(sec))} ${s}`;
  if (sec < 3600) return `${Math.round(sec / 60)} ${m}`;
  return `${Math.floor(sec / 3600)} ${h} ${Math.round((sec % 3600) / 60)} ${m}`;
}
const fmtTime = (ms) => new Date(ms).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
function initials(name) {
  const parts = String(name).trim().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2);
  return s.toLocaleUpperCase(LOCALE);
}
function hue(id) {
  let h = 2166136261;
  for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) % 360;
}
const grad = (id) => { const h = hue(id); return `linear-gradient(135deg, hsl(${h} 72% 62%), hsl(${(h + 35) % 360} 70% 50%))`; };
/** Avatar kutusunun içi: kişinin fotoğrafı (hazır resim ya da yüklenen resim), yoksa seçtiği
 *  çizim profil resmi. */
const face = (fp, name) => {
  const url = state.avatars.get(fp);
  return url ? `<img src="${esc(url)}" alt="" draggable="false">` : workAvatarSvg(workAvatarOf(fp));
};

// İş profil resmi: kişinin seçtiği numara (keşif duyurusuyla gelir), seçmediyse parmak izinden
// türetilen numara. Çevrimdışı kişiler için son bilinen seçim bu bilgisayarda saklanır.
const WA_CACHE_KEY = 'ff.workAvatars';
const waCache = (() => { try { return JSON.parse(localStorage.getItem(WA_CACHE_KEY)) || {}; } catch { return {}; } })();
function rememberWorkAvatars(peers) {
  let changed = false;
  for (const p of peers || []) {
    if (p.fingerprint && p.workAvatar && waCache[p.fingerprint] !== p.workAvatar) {
      waCache[p.fingerprint] = p.workAvatar;
      changed = true;
    }
  }
  if (changed) try { localStorage.setItem(WA_CACHE_KEY, JSON.stringify(waCache)); } catch { /* yalnızca önbellek */ }
}
function autoWorkAvatar(fp) {
  let h = 2166136261;
  for (const c of String(fp || '')) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % WORK_AVATARS) + 1;
}
function workAvatarOf(fp) {
  if (fp && fp === state.device?.fingerprint) return state.settings?.workAvatar || autoWorkAvatar(fp);
  return state.peers.find((p) => p.fingerprint === fp)?.workAvatar || waCache[fp] || autoWorkAvatar(fp);
}
const fpShort = (fp) => (fp || '').slice(0, 16).toUpperCase().match(/.{4}/g)?.join(' ') ?? '';

const ic = {
  up: '<svg viewBox="0 0 24 24"><path d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 5v14m0 0-6-6m6 6 6-6"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  reveal: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 7v10a2 2 0 0 0 2 2h12l4-8H7l-4 8"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>',
  windows: '<svg viewBox="0 0 24 24"><path d="M3 5.5 10.5 4.5v7H3zM12 4.3 21 3v8.5h-9zM3 12.5h7.5v7L3 18.5zM12 12.5h9V21l-9-1.3z" fill="currentColor" stroke="none"/></svg>',
  macos: '<svg viewBox="0 0 24 24"><path d="M16 3c-1 .1-2.2.7-2.9 1.5-.6.7-1.2 1.8-1 2.9 1.1 0 2.2-.6 2.9-1.4.7-.8 1.1-1.9 1-3zM19.5 16.6c-.5 1.2-.8 1.7-1.4 2.7-.9 1.4-2.2 3.1-3.8 3.1-1.4 0-1.8-.9-3.7-.9s-2.3.9-3.7.9c-1.6 0-2.8-1.6-3.7-3C.7 15.6.4 11.2 2 8.8c1.1-1.7 2.9-2.7 4.6-2.7 1.7 0 2.8.9 4.2.9 1.4 0 2.2-.9 4.2-.9 1.5 0 3.1.8 4.2 2.2-3.7 2-3.1 7.3.3 8.3z" fill="currentColor" stroke="none"/></svg>',
  linux: '<svg viewBox="0 0 24 24"><path d="M4 17l6-6-6-6M12 19h8"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
  ban: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  checks: '<svg viewBox="0 0 24 24"><path d="m3 12 5 5L18 7M13 16l1 1L22 9"/></svg>',
  clipAttach: '<svg viewBox="0 0 24 24"><path d="M20 11.5 12.4 19a5 5 0 0 1-7.1-7.1l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7l-7.8 7.8a1.7 1.7 0 0 1-2.4-2.4l7.1-7.1"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>',
  clip: '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h4"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  users: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><path d="M16 4.8a3.2 3.2 0 0 1 0 6.4M18 13.8c2 .7 3 2.5 3 5.2"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>',
  screen: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M12 13V7M9.5 9.5 12 7l2.5 2.5"/></svg>',
};
const osIcon = (os) => ic[os === 'macos' ? 'macos' : os === 'linux' ? 'linux' : 'windows'];

// ───────────────────────────── Bildirimler ─────────────────────────────

function toast(msg, { type = 'info', action, onAction, timeout = 4500 } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${type === 'error' || type === 'warn' ? ic.alert : type === 'success' ? ic.check : type === 'offline' ? ic.clock : ''}<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { onAction?.(); dismiss(); };
  $('#toasts').appendChild(el);
  const dismiss = () => { el.classList.add('out'); setTimeout(() => el.remove(), 200); };
  setTimeout(dismiss, timeout);
}

async function call(cmd, args) {
  try {
    return await api.invoke(cmd, args);
  } catch (e) {
    toast(String(e), { type: 'error', timeout: 6000 });
    throw e;
  }
}

// ───────────────────────────── Modallar ─────────────────────────────

let modalKind = null;
let modalOnClose = null;

function openModal(kind, html, { onClose } = {}) {
  closeModal();
  modalKind = kind;
  modalOnClose = onClose || null;
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const first = root.querySelector('[autofocus]');
  if (first) setTimeout(() => { first.focus(); first.select?.(); }, 30);
  return root.firstElementChild;
}

function closeModal() {
  const cb = modalOnClose;
  const wasOther = modalKind && modalKind !== 'incoming';
  modalKind = null;
  modalOnClose = null;
  $('#modal-root').innerHTML = '';
  cb?.();
  // Bekleyen gelen istek varsa, kapanan pencereden sonra göster (hemen başka pencere
  // açılmadıysa).
  if (wasOther && state.incoming.length) setTimeout(() => { if (!modalKind) showNextIncoming(); }, 0);
}

$('#modal-root').addEventListener('mousedown', (e) => {
  if (e.target === e.currentTarget && modalKind !== 'incoming' && modalKind !== 'welcome') closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (modalKind && modalKind !== 'incoming' && modalKind !== 'welcome') closeModal();
  else if (!modalKind && !$('#screen-viewer').hidden) closeScreenViewer();
  else if (document.getElementById('status-menu')) closeStatusMenu();
  else if (document.getElementById('react-pop')) closeReactPicker();
  else if (!modalKind && officeOpen()) {
    if (officeState.mod?.pickMode) setOfficePick(false);
    else closeOffice();
  }
  else if (!modalKind && chatOpen() && !$('#mention-pop').hidden) $('#mention-pop').hidden = true;
  else if (!modalKind && chatOpen() && (chatx.reply || chatx.edit)) cancelCompose();
  else if (!modalKind && chatOpen() && !$('#chat-searchbar').hidden) closeSearch();
  else if (!modalKind && chatOpen()) closeChat();
  else if (!modalKind && shareOpen()) closeShare();
  else if (!modalKind && pollOpen()) closePoll();
});

// ───────────────────────────── Üst çubuk ─────────────────────────────

function renderMe() {
  if (!state.settings) return;
  $('#me-name').textContent = state.settings.deviceName;
  const ip = state.ips[0] || '';
  $('#me-ip').textContent = ip;
  $('#empty-ip').textContent = ip || '—';
  $('#me').title = `Durumunuzu değiştirmek için tıklayın · ${state.ips.join(', ')} · port ${state.device?.port ?? ''}`;
  const av = $('#me-avatar');
  const fp = state.device?.fingerprint;
  av.style.background = grad(fp);
  av.innerHTML = face(fp, state.settings.deviceName);
  renderMyStatus();
}

// ───────────────────────────── Cihazlar ─────────────────────────────

// Ana ekran: çevrimiçi kişiler ve daha önce görülen (şu an kapalı) kişiler aynı listededir.
// Kapanan kişinin kartı kaybolmaz, "çevrimdışı" görünüme geçer; ona yine mesaj ve dosya
// bırakılabilir (kişi açılınca kendiliğinden gider). En çok iletişim kurulan kişiler "Favoriler"de.

const KNOWN_KEY = 'ff-known-peers';
const INTERACT_KEY = 'ff-interact';
const FAV_KEY = 'ff-favorites';
const loadJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const saveJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* önemli değil */ } };
const people = {
  known: loadJson(KNOWN_KEY, {}),          // parmak izi → { name, os, version, ip, lastSeen }
  interact: loadJson(INTERACT_KEY, {}),    // parmak izi → { n, at } (zamanla azalan etkileşim puanı)
  pinned: new Set(loadJson(FAV_KEY, [])),  // elle favorilere eklenenler
  savedAt: 0,
  online: new Map(),                       // kartın son çizildiği çevrimiçi durumu (geçiş animasyonu için)
};
const FP_RE = /^[0-9a-f]{64}$/;
const HALF_LIFE = 14 * 86400e3; // etkileşim puanı iki haftada yarıya iner
const FAV_MAX = 6;

function interactScore(fp, now = Date.now()) {
  const x = people.interact[fp];
  return x ? x.n * 0.5 ** ((now - x.at) / HALF_LIFE) : 0;
}

/** Bir kişiyle yapılan iş (mesaj, dosya) puanını artırır; en çok iletişim kurulanlar favorilere çıkar. */
function bumpInteract(fp, w = 1) {
  if (!fp || !FP_RE.test(fp) || fp === myFp()) return;
  const now = Date.now();
  people.interact[fp] = { n: interactScore(fp, now) + w, at: now };
  saveJson(INTERACT_KEY, people.interact);
  schedulePeers();
}

let peersQueued = false;
function schedulePeers() {
  if (peersQueued) return;
  peersQueued = true;
  requestAnimationFrame(() => { peersQueued = false; renderPeers(); });
}

const DISMISS_KEY = 'ff-dismissed';
const KNOWN_MAX = 200;      // kalıcı listede en fazla bu kadar kişi (en eski görülenler düşer)
const STABLE_MS = 120e3;    // sohbet geçmişi olmayan cihaz en az bu kadar görünmüş olmalı
people.dismissed = new Set(loadJson(DISMISS_KEY, [])); // "Listeden kaldır" denen kapalı kişiler
people.firstSeen = new Map(); // parmak izi → bu oturumda kesintisiz görülmeye başladığı an
for (const fp of Object.keys(people.known)) if (!FP_RE.test(fp)) delete people.known[fp];

// Keşif (UDP) duyuruları imzasızdır: ağdaki biri uydurma parmak izleriyle sahte cihazlar
// duyurabilir. Kalıcı listeye yalnızca TLS ile doğrulanmış biriyle (birebir sohbet ya da dosya
// geçmişi var, ya da güvenilir) ya da bir süre kesintisiz görünen cihazlar girer.
function verifiedPeer(p, now) {
  const c = state.chats.get(p.fingerprint);
  return (c && !c.group) || p.trusted || now - (people.firstSeen.get(p.fingerprint) ?? now) >= STABLE_MS;
}

/** Doğrulanmış çevrimiçi cihazları ve birebir sohbeti olan kişileri "bilinen kişiler"e kaydeder. */
function rememberPeers() {
  const now = Date.now();
  let dirty = false;
  const here = new Set();
  for (const p of state.peers) {
    const fp = p.fingerprint;
    if (!fp || !FP_RE.test(fp) || fp === myFp()) continue;
    here.add(fp);
    if (!people.firstSeen.has(fp)) people.firstSeen.set(fp, now);
    if (!verifiedPeer(p, now)) continue;
    if (people.dismissed.delete(fp)) saveJson(DISMISS_KEY, [...people.dismissed]); // yeniden açıldı
    const k = people.known[fp];
    if (!k || k.name !== p.name || k.os !== p.os || k.ip !== p.ip || k.version !== p.version) dirty = true;
    people.known[fp] = { name: p.name, os: p.os, version: p.version || '', ip: p.ip, lastSeen: now };
  }
  for (const fp of people.firstSeen.keys()) if (!here.has(fp)) people.firstSeen.delete(fp);
  for (const c of state.chats.values()) {
    const fp = c.fingerprint;
    if (c.group || !FP_RE.test(fp) || people.known[fp] || people.dismissed.has(fp) || fp === myFp()) continue;
    people.known[fp] = { name: c.name, os: '', version: '', ip: '', lastSeen: c.last?.at || 0 };
    dirty = true;
  }
  const keys = Object.keys(people.known);
  if (keys.length > KNOWN_MAX) {
    keys.filter((fp) => !people.pinned.has(fp) && !here.has(fp))
      .sort((a, b) => (people.known[a].lastSeen || 0) - (people.known[b].lastSeen || 0))
      .slice(0, keys.length - KNOWN_MAX)
      .forEach((fp) => delete people.known[fp]);
    dirty = true;
  }
  if (dirty || now - people.savedAt > 60e3) {
    people.savedAt = now;
    saveJson(KNOWN_KEY, people.known);
  }
}

function seenAgo(ms) {
  if (!ms) return 'uzun süredir görülmedi';
  const d = Date.now() - ms;
  if (d < 90e3) return 'az önce çıktı';
  if (d < 3600e3) return `${Math.round(d / 60e3)} dk önce görüldü`;
  if (d < 86400e3) return `${Math.round(d / 3600e3)} sa önce görüldü`;
  if (d < 7 * 86400e3) return `${Math.round(d / 86400e3)} gün önce görüldü`;
  return `${new Date(ms).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })} tarihinde görüldü`;
}

/** Ekrandaki tüm kişiler: { fp, peer (çevrimiçiyse), name, ... }. */
function allPeople() {
  const list = [];
  const seen = new Set();
  for (const p of state.peers) {
    if (!p.fingerprint || seen.has(p.fingerprint)) continue;
    seen.add(p.fingerprint);
    list.push({ fp: p.fingerprint, peer: p, name: p.name, os: p.os, online: true, lastSeen: Date.now() });
  }
  for (const [fp, k] of Object.entries(people.known)) {
    if (seen.has(fp) || fp === myFp()) continue;
    seen.add(fp);
    list.push({ fp, peer: null, name: k.name, os: k.os, version: k.version, ip: k.ip, online: false, lastSeen: k.lastSeen || 0 });
  }
  return list;
}

const personName = (fp) => peerByFp(fp)?.name || people.known[fp]?.name || state.chats.get(fp)?.name || 'Kişi';

function renderPeers() {
  rememberPeers();
  rememberWorkAvatars(state.peers);
  const now = Date.now();
  const list = allPeople();
  const online = list.filter((x) => x.online).length;
  $('#peer-count').textContent = online;
  $('#peer-count').title = `${online} kişi çevrimiçi`;
  const off = list.length - online;
  $('#peer-count-off').hidden = off === 0;
  $('#peer-count-off').textContent = `${off} kapalı`;
  $('#peers-scroll').hidden = list.length === 0;
  $('#peers-empty').hidden = list.length > 0;
  $('#drop-hint').hidden = online === 0;
  $('#btn-batch').hidden = online < 2;

  // Favoriler: elle eklenenler + en çok iletişim kurulanlar (yeterince etkileşim varsa).
  const byScore = (a, b) => interactScore(b.fp, now) - interactScore(a.fp, now);
  const pinned = list.filter((x) => people.pinned.has(x.fp) && !isBlocked(x.fp));
  const auto = list
    .filter((x) => !people.pinned.has(x.fp) && !isBlocked(x.fp) && interactScore(x.fp, now) >= 3)
    .sort(byScore)
    .slice(0, Math.max(0, FAV_MAX - pinned.length));
  const favs = [...pinned, ...auto];
  const favSet = new Set(favs.map((x) => x.fp));
  // Önce çevrimiçiler (ada göre), sonra kapalılar (en son görülen önce).
  const order = (a, b) => (b.online - a.online)
    || (a.online ? a.name.localeCompare(b.name, LOCALE) : b.lastSeen - a.lastSeen);
  favs.sort(order);
  const rest = list.filter((x) => !favSet.has(x.fp)).sort(order);
  $('#fav-section').hidden = favs.length === 0;
  $('#all-label').hidden = favs.length === 0 || rest.length === 0;
  $('#peers').closest('.peer-section').hidden = rest.length === 0;

  const existing = new Map([...document.querySelectorAll('#peers-scroll .peer')].map((el) => [el.dataset.fp, el]));
  const place = (container, items) => {
    items.forEach((x, i) => {
      let el = existing.get(x.fp);
      existing.delete(x.fp);
      if (!el) {
        el = document.createElement('div');
        el.className = 'peer enter';
        el.dataset.fp = x.fp;
        el.style.setProperty('--i', Math.min(i, 12));
        setTimeout(() => el.classList.remove('enter'), 700);
      }
      // Çevrimiçi ↔ kapalı geçişi: kart yerinde kalır, görünümü yumuşakça değişir.
      const was = people.online.get(x.fp);
      if (was !== undefined && was !== x.online) {
        el.classList.remove('wake', 'sleep');
        void el.offsetWidth;
        el.classList.add(x.online ? 'wake' : 'sleep');
        setTimeout(() => el.classList.remove('wake', 'sleep'), 1400);
      }
      people.online.set(x.fp, x.online);
      el.classList.toggle('offline', !x.online);
      el.classList.toggle('fav', favSet.has(x.fp));
      if (x.peer) el.dataset.id = x.peer.id;
      else delete el.dataset.id;
      const p = x.peer;
      const sig = JSON.stringify([x.name, x.online, p?.ip, x.os, p?.version, p?.trusted, isBlocked(x.fp), p?.manualAddr, p?.status,
        x.online && canSendUpdate(p),
        unreadOf(x.fp), state.avatars.get(x.fp)?.length || 0, workAvatarOf(x.fp), people.pinned.has(x.fp), favSet.has(x.fp),
        x.online ? 0 : Math.floor((now - x.lastSeen) / 60e3)]);
      if (el.dataset.sig !== sig) {
        el.dataset.sig = sig;
        el.innerHTML = peerInner(x);
      }
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
    });
  };
  place($('#favs'), favs);
  place($('#peers'), rest);
  existing.forEach((el) => { people.online.delete(el.dataset.fp); el.remove(); });
  officeSyncPeople();
}
// "x dk önce görüldü" yazıları güncel kalsın.
setInterval(schedulePeers, 60e3);

function peerInner(x) {
  const p = x.peer;
  const blocked = isBlocked(x.fp);
  const pinned = people.pinned.has(x.fp);
  const unread = unreadOf(x.fp);
  const sub = x.online
    ? `${esc(p.ip)}${p.version ? ` · v${esc(p.version)}` : ''}`
    : esc(seenAgo(x.lastSeen));
  const later = x.online ? '' : ' (kişi açılınca gönderilir)';
  return `
      <div class="corner">
        <button class="icon-btn sm star ${pinned ? 'on' : ''}" data-act="fav" title="${pinned ? 'Favorilerden çıkar' : 'Favorilere ekle'}">${ic.star}</button>
        ${p ? `<button class="icon-btn sm ${p.trusted ? 'on' : ''}" data-act="trust"
          title="${p.trusted ? 'Güveni kaldır (her gönderimde sorulsun)' : 'Güvenilir yap (gönderdikleri sormadan kabul edilsin)'}">${ic.shield}</button>` : ''}
        ${p?.manualAddr || !x.online ? `<button class="icon-btn sm" data-act="forget" title="Listeden kaldır">${ic.trash}</button>` : ''}
      </div>
      <div class="avatar-wrap">
        <div class="avatar" style="background:${grad(x.fp)}">${face(x.fp, x.name)}</div>
        <span class="presence ${x.online ? `on st-${esc(p.status || 'ok')}` : 'off'}" title="${x.online ? 'Çevrimiçi' : 'Çevrimdışı'}"></span>
        ${x.os ? `<span class="os">${osIcon(x.os)}</span>` : ''}
      </div>
      <div class="name" title="${esc(x.name)}">${esc(x.name)}</div>
      <div class="peer-status">${x.online
        ? (p.status ? statusChip(p.status) : '<span class="state-chip on">Çevrimiçi</span>')
        : '<span class="state-chip off">Çevrimdışı</span>'}</div>
      <div class="addr" title="${x.online ? '' : 'Mesaj ve dosyalarınız kişi Nearby\'ı açınca kendiliğinden iletilir'}">${sub}</div>
      <div class="badges">
        ${blocked ? `<span class="badge blocked">${ic.ban}Engellendi</span>` : ''}
        ${p?.trusted ? `<span class="badge trusted">${ic.shield}Güvenilir</span>` : ''}
        ${p?.manualAddr ? '<span class="badge manual">Elle eklendi</span>' : ''}
        ${x.online && canSendUpdate(p) ? `<button class="badge send-update" data-act="sendupdate"
          title="${esc(x.name)} eski sürümü (v${esc(p.version)}) kullanıyor. Onaylarsa v${esc(state.update.latest)} kurulur.">${ic.up}Güncellemeyi gönder</button>` : ''}
      </div>
      <div class="actions">
        <button class="btn soft small" data-act="files" title="Dosya gönder${later}">${ic.file}<span>Dosya</span></button>
        <button class="btn soft small" data-act="folder" title="Klasör gönder${later}">${ic.folder}<span>Klasör</span></button>
        ${x.online ? `<button class="btn soft small sq-btn" data-act="clip" title="Panodakini gönder (${K('Ctrl+V')}): metin, ekran görüntüsü veya kopyalanan dosyalar">${ic.clip}</button>` : ''}
        <button class="btn soft small sq-btn chat-btn" data-act="chat" title="${x.online ? 'Mesaj gönder' : 'Mesaj bırak: kişi açılınca iletilir'}">${ic.chat}${unread ? `<span class="dot-badge">${unread}</span>` : ''}</button>
      </div>
      <div class="drop-label">${x.online ? `Bırak → ${esc(x.name)}` : `Bırak → ${esc(x.name)}<small>açılınca gönderilecek</small>`}</div>`;
}

$('#peers-scroll').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  const card = e.target.closest('.peer');
  if (!btn || !card) return;
  const fp = card.dataset.fp;
  const peer = peerByFp(fp);
  const name = personName(fp);
  switch (btn.dataset.act) {
    case 'files': return peer ? pickAndSend(peer, false) : pickAndQueue(fp, false);
    case 'folder': return peer ? pickAndSend(peer, true) : pickAndQueue(fp, true);
    case 'chat': return openChat(fp, name);
    case 'clip': return peer && sendClipboard([peer.id]);
    case 'sendupdate': return peer && sendUpdateTo(peer, btn);
    case 'fav': {
      if (people.pinned.has(fp)) people.pinned.delete(fp);
      else people.pinned.add(fp);
      saveJson(FAV_KEY, [...people.pinned]);
      toast(people.pinned.has(fp) ? `${name} favorilere eklendi` : `${name} favorilerden çıkarıldı`, { type: 'success', timeout: 2500 });
      return renderPeers();
    }
    case 'trust': {
      if (!peer) return;
      const trusted = !peer.trusted;
      state.settings = await call('set_trusted', { fingerprint: peer.fingerprint, name: peer.name, trusted });
      toast(trusted ? `${peer.name} artık güvenilir: gönderdikleri sormadan kabul edilecek` : `${peer.name} için artık onay istenecek`, { type: 'success' });
      return;
    }
    case 'forget':
      if (peer?.manualAddr) return call('forget_manual_peer', { address: peer.manualAddr });
      if (!peer) {
        delete people.known[fp];
        people.pinned.delete(fp);
        delete people.interact[fp];
        people.dismissed.add(fp); // sohbet geçmişinden geri eklenmesin
        saveJson(DISMISS_KEY, [...people.dismissed]);
        saveJson(KNOWN_KEY, people.known);
        saveJson(FAV_KEY, [...people.pinned]);
        saveJson(INTERACT_KEY, people.interact);
        toast(`${name} listeden kaldırıldı; yeniden açılınca tekrar görünür`, { timeout: 3500 });
        return renderPeers();
      }
  }
});

// Kartın üzerinde fareyi izleyen yumuşak ışık (styles.css: .peer::before).
$('#peers-scroll').addEventListener('pointermove', (e) => {
  const card = e.target.closest('.peer');
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty('--mx', `${e.clientX - r.left}px`);
  card.style.setProperty('--my', `${e.clientY - r.top}px`);
});

/** Kapalı kişiye dosya/klasör bırakır: kişi Nearby'ı açınca kendiliğinden gönderilir. */
async function pickAndQueue(fp, directory) {
  const name = personName(fp);
  const sel = await api.pick({
    multiple: true,
    directory,
    title: directory ? `${name} için klasörler (açılınca gönderilecek)` : `${name} için dosyalar (açılınca gönderilecek)`,
  });
  if (!sel) return;
  queueFiles(fp, Array.isArray(sel) ? sel : [sel]);
}

async function pickAndSend(peer, directory) {
  const sel = await api.pick({
    multiple: true,
    directory,
    title: directory ? `${peer.name} cihazına gönderilecek klasörler` : `${peer.name} cihazına gönderilecek dosyalar`,
  });
  if (!sel) return;
  sendPaths(peer, Array.isArray(sel) ? sel : [sel]);
}

async function sendPaths(peer, paths) {
  if (!paths?.length) return;
  try {
    await call('send_paths', { peerIds: [peer.id], paths });
  } catch { /* toast gösterildi */ }
}

// ───────────────────────────── Panoyu gönder ─────────────────────────────

// Pano dosyalarının adında kullanılan yerel tarih-saat, ör. "2026-11-05 14.32.10".
function clipStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

async function sendClipboard(peerIds) {
  if (!peerIds.length) return;
  try {
    const r = await call('send_clipboard', { peerIds, stamp: clipStamp() });
    const who = peerIds.length === 1 ? state.peers.find((p) => p.id === peerIds[0])?.name || '' : `${r.count} kişi`;
    const msg = {
      text: `Panodaki metin mesaj olarak gönderildi → ${who}`,
      image: `Ekran görüntüsü gönderiliyor → ${who}`,
      files: `Kopyalanan dosyalar gönderiliyor → ${who}`,
      textfile: `Uzun metin .txt dosyası olarak gönderiliyor → ${who}`,
    }[r.kind];
    toast(msg || 'Gönderildi', { type: 'success' });
  } catch { /* toast gösterildi */ }
}

// Birden fazla cihaz varken Ctrl+V: alıcı seçimi.
function showClipboardTargets() {
  const selected = new Set();
  const m = openModal('clip', `
    <h3>Panodakini gönder</h3>
    <p class="lead">Kısa metin mesaj olarak, ekran görüntüsü ve kopyalanan dosyalar dosya olarak gider.</p>
    <div class="field">
      <div class="label-row"><label>Alıcılar</label><button class="link-btn" id="c-all">Tümünü seç</button></div>
      <div class="recips" id="c-recips"></div>
    </div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="c-send" disabled>Gönder</button>
    </div>`);
  const peers = () => state.peers.filter((p) => !p.blocked);
  const render = () => {
    m.querySelector('#c-recips').innerHTML = peers().map((p) => `
      <label class="recip ${selected.has(p.id) ? 'on' : ''}" data-id="${esc(p.id)}">
        <input type="checkbox" ${selected.has(p.id) ? 'checked' : ''} />
        <span class="avatar" style="background:${grad(p.fingerprint)}">${esc(initials(p.name))}</span>
        <span class="r-name">${esc(p.name)}</span><span class="muted small">${esc(p.ip)}</span>
      </label>`).join('');
    m.querySelector('#c-all').textContent = selected.size === peers().length ? 'Hiçbirini seçme' : 'Tümünü seç';
    const send = m.querySelector('#c-send');
    send.disabled = !selected.size;
    send.textContent = selected.size > 1 ? `${selected.size} kişiye gönder` : 'Gönder';
  };
  m.querySelector('#c-recips').addEventListener('change', (e) => {
    const id = e.target.closest('.recip')?.dataset.id;
    if (!id) return;
    e.target.checked ? selected.add(id) : selected.delete(id);
    render();
  });
  m.querySelector('#c-all').onclick = () => {
    if (selected.size === peers().length) selected.clear();
    else peers().forEach((p) => selected.add(p.id));
    render();
  };
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#c-send').onclick = () => { const ids = [...selected]; closeModal(); sendClipboard(ids); };
  render();
}

// Ana ekranda (yazı alanı dışında) Ctrl+V: panodakini gönder.
document.addEventListener('paste', (e) => {
  if (e.target.closest?.('input, textarea, [contenteditable]') || modalKind || chatOpen()) return;
  const peers = state.peers.filter((p) => !p.blocked);
  if (!peers.length) return toast('Ağda gönderilecek cihaz yok', { type: 'error' });
  e.preventDefault();
  if (peers.length === 1) sendClipboard([peers[0].id]);
  else showClipboardTargets();
});

// ───────────────────────────── Toplu gönder ─────────────────────────────

const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
let batch = null; // açık "Toplu gönder" penceresi (sürükle-bırak ve cihaz güncellemeleri için)

function showBatch(initialPaths = [], preselected = []) {
  const selected = new Set(preselected);
  let paths = [...new Set(initialPaths)];
  const m = openModal('batch', `
    <h3>Toplu gönder</h3>
    <p class="lead">Aynı dosyaları birden fazla kişiye gönderin. Her alıcı kendi ekranında ayrıca onaylar.</p>
    <div class="field">
      <div class="label-row"><label>Alıcılar</label><button class="link-btn" id="b-all"></button></div>
      <div class="recips" id="b-recips"></div>
    </div>
    <div class="field">
      <label>Gönderilecekler</label>
      <div class="picked" id="b-picked"></div>
      <div class="row">
        <button class="btn ghost small" id="b-files">${ic.file}Dosya ekle</button>
        <button class="btn ghost small" id="b-folder">${ic.folder}Klasör ekle</button>
      </div>
    </div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="b-send" disabled>Gönder</button>
    </div>`, { onClose: () => { batch = null; } });

  const available = () => state.peers.filter((p) => !p.blocked);
  const render = () => {
    const peers = available();
    [...selected].forEach((id) => { if (!peers.some((p) => p.id === id)) selected.delete(id); });
    m.querySelector('#b-recips').innerHTML = peers.length
      ? peers.map((p) => `
        <label class="recip ${selected.has(p.id) ? 'on' : ''}" data-id="${esc(p.id)}">
          <input type="checkbox" ${selected.has(p.id) ? 'checked' : ''} />
          <span class="avatar" style="background:${grad(p.fingerprint)}">${face(p.fingerprint, p.name)}</span>
          <span class="r-name">${esc(p.name)}</span><span class="muted small">${esc(p.ip)}</span>
        </label>`).join('')
      : '<span class="muted small">Ağda gönderilebilecek cihaz yok</span>';
    m.querySelector('#b-all').textContent = peers.length && selected.size === peers.length ? 'Hiçbirini seçme' : 'Tümünü seç';
    const picked = m.querySelector('#b-picked');
    picked.classList.toggle('empty-drop', paths.length === 0);
    picked.innerHTML = paths.length
      ? paths.map((p, i) => `
        <div class="f">${ic.file}<span class="n" title="${esc(p)}">${esc(baseName(p))}</span>
        <button class="icon-btn sm" data-rm="${i}" title="Listeden çıkar">${ic.x}</button></div>`).join('')
      : 'Dosya veya klasörleri buraya sürükleyin<br>ya da aşağıdan ekleyin';
    const send = m.querySelector('#b-send');
    send.disabled = !selected.size || !paths.length;
    send.textContent = selected.size ? `${selected.size} kişiye gönder` : 'Gönder';
  };
  const add = (more) => { paths = [...new Set([...paths, ...more])]; render(); };

  m.querySelector('#b-recips').addEventListener('change', (e) => {
    const id = e.target.closest('.recip')?.dataset.id;
    if (!id) return;
    e.target.checked ? selected.add(id) : selected.delete(id);
    render();
  });
  m.querySelector('#b-all').onclick = () => {
    const peers = available();
    if (selected.size === peers.length) selected.clear();
    else peers.forEach((p) => selected.add(p.id));
    render();
  };
  m.querySelector('#b-picked').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { paths.splice(Number(rm.dataset.rm), 1); render(); }
  });
  const pick = async (directory) => {
    const sel = await api.pick({ multiple: true, directory, title: directory ? 'Gönderilecek klasörler' : 'Gönderilecek dosyalar' });
    if (sel) add(Array.isArray(sel) ? sel : [sel]);
  };
  m.querySelector('#b-files').onclick = () => pick(false);
  m.querySelector('#b-folder').onclick = () => pick(true);
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#b-send').onclick = async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    // Büyük klasörlerin taranması sürerken ikinci tıklama aynı gönderimi tekrar başlatmasın.
    btn.disabled = true;
    const ids = [...selected];
    try {
      const started = await call('send_paths', { peerIds: ids, paths });
      closeModal();
      toast(`${started.length} kişiye gönderim başladı`, { type: 'success' });
    } catch {
      btn.disabled = false; /* toast gösterildi */
    }
  };

  batch = { add, render };
  render();
}
$('#btn-batch').onclick = () => showBatch();

function showAddPeer() {
  const m = openModal('add', `
    <h3>IP adresiyle cihaz ekle</h3>
    <p class="lead">Otomatik bulunamayan bir bilgisayarı adresiyle ekleyin. Adresi o bilgisayardaki Nearby'ın üst çubuğunda görebilirsiniz.</p>
    <div class="field">
      <label for="addr">Adres</label>
      <input class="input" id="addr" placeholder="ör. 192.168.1.40" autofocus spellcheck="false" />
      <span class="help">Farklı bir port kullanıyorsa: 192.168.1.40:47317</span>
      <div class="err" id="add-err"></div>
    </div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="add-go">Bağlan ve ekle</button>
    </div>`);
  const input = m.querySelector('#addr');
  const go = m.querySelector('#add-go');
  m.querySelector('[data-close]').onclick = closeModal;
  const submit = async () => {
    const address = input.value.trim();
    if (!address) return input.focus();
    go.disabled = true;
    go.textContent = 'Bağlanılıyor…';
    m.querySelector('#add-err').textContent = '';
    try {
      const peer = await api.invoke('add_manual_peer', { address });
      closeModal();
      toast(`${peer.name} eklendi`, { type: 'success' });
    } catch (e) {
      m.querySelector('#add-err').textContent = String(e);
      go.disabled = false;
      go.textContent = 'Bağlan ve ekle';
    }
  };
  go.onclick = submit;
  input.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
}
$('#btn-add-peer').onclick = showAddPeer;
$('#link-add-peer').onclick = (e) => { e.preventDefault(); showAddPeer(); };

// ───────────────────────────── Aktarımlar ─────────────────────────────

function statusText(t) {
  const pct = t.total > 0 ? Math.floor((t.done / t.total) * 100) : 100;
  switch (t.status) {
    case 'waiting':
      // Kopan bağlantıdan sonra yeniden deneme bekleniyorsa nedeni gösterilir.
      if (t.error) return [t.error, t.done > 0 ? `%${pct} · ${fmtBytes(t.done)} / ${fmtBytes(t.total)}` : ''];
      return [t.direction === 'send' ? 'Karşı tarafın onayı bekleniyor…' : 'Hazırlanıyor…', ''];
    case 'active': {
      const eta = t.speed > 0 ? fmtEta((t.total - t.done) / t.speed) : '';
      const resumed = t.resumed ? ' · kaldığı yerden' : '';
      return [`%${pct} · ${fmtBytes(t.done)} / ${fmtBytes(t.total)}${resumed}`, t.speed > 0 ? `${fmtSpeed(t.speed)}${eta ? ` · ${eta}` : ''}` : ''];
    }
    case 'done': {
      // Kaldığı yerden devam eden aktarımda süre (ve ortalama hız) anlamlı değil.
      const secs = t.finishedAt && t.createdAt && !t.resumed ? (t.finishedAt - t.createdAt) / 1000 : 0;
      const avg = secs > 0.5 ? ` · ort. ${fmtSpeed(t.total / secs)}` : '';
      const label = t.direction === 'send' ? 'Gönderildi' : 'Alındı';
      return [`${label}${t.resumed ? ' · kaldığı yerden devam edildi' : ''}`, `${whenLabel(t.finishedAt || Date.now())}${avg}`];
    }
    case 'paused':
      return [t.error || 'Duraklatıldı · devam ettirince kaldığı yerden sürer', `%${pct} · ${fmtBytes(t.done)} / ${fmtBytes(t.total)}`];
    case 'declined': return [t.error || 'Reddedildi', whenLabel(t.finishedAt)];
    case 'cancelled': return [t.error || 'İptal edildi', whenLabel(t.finishedAt)];
    default: return [t.error || 'Başarısız oldu', whenLabel(t.finishedAt)];
  }
}

// Bugünse saat, değilse "Dün 14:05" / "3 Kas 14:05".
function whenLabel(ms) {
  if (!ms) return '';
  const label = dayLabel(ms);
  if (label === 'Bugün') return fmtTime(ms);
  if (label === 'Dün') return `${t('Dün')} ${fmtTime(ms)}`;
  return `${new Date(ms).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })} ${fmtTime(ms)}`;
}

function transferActions(t) {
  if (t.status === 'waiting' || t.status === 'active') {
    const pause = t.direction === 'send' && t.resumable
      ? `<button class="icon-btn sm" data-act="pause" title="Duraklat (alıcıdaki yarım dosyalar korunur)">${ic.pause}</button>` : '';
    return `${pause}<button class="icon-btn sm" data-act="cancel" title="İptal et">${ic.x}</button>`;
  }
  let html = '';
  if (t.status === 'paused' && t.direction === 'send') {
    html += `<button class="icon-btn sm" data-act="retry" title="Devam ettir">${ic.play}</button>`;
  }
  if (t.status === 'done' && t.direction === 'receive' && t.savePath) {
    html += `<button class="icon-btn sm" data-act="reveal" title="Klasörde göster">${ic.reveal}</button>`;
  }
  if (t.direction === 'send' && t.sources?.length && t.status !== 'paused') {
    const title = t.status === 'done' ? 'Tekrar gönder'
      : t.status === 'failed' ? 'Tekrar dene (alıcıda yarım kaldıysa kaldığı yerden devam eder)' : 'Tekrar dene';
    html += `<button class="icon-btn sm" data-act="retry" title="${title}">${ic.retry}</button>`;
  }
  html += `<button class="icon-btn sm faint" data-act="remove" title="Geçmişten sil">${ic.trash}</button>`;
  return html;
}

function renderTransfer(t) {
  const list = $('#transfers');
  let el = document.getElementById(`t-${t.id}`);
  if (!el) {
    el = document.createElement('div');
    el.id = `t-${t.id}`;
    el.dataset.id = t.id;
    el.innerHTML = `
      <div class="dir"></div>
      <div class="title"></div>
      <div class="t-actions"></div>
      <div class="sub"></div>
      <div class="bar"><i></i></div>
      <div class="status"><span class="st"></span><span class="sp"></span></div>`;
    list.prepend(el);
  }
  el.className = `transfer ${t.direction} ${t.status}`;
  el.querySelector('.dir').innerHTML = t.direction === 'send' ? ic.up : ic.down;
  const title = el.querySelector('.title');
  title.textContent = t.title;
  title.title = t.currentFile ? `Şu an: ${t.currentFile}` : t.title;
  el.querySelector('.sub').textContent =
    `${t.direction === 'send' ? '→' : '←'} ${t.peerName} · ${t.fileCount} dosya · ${fmtBytes(t.total)}`;
  el.querySelector('.bar i').style.width = `${t.total > 0 ? (t.done / t.total) * 100 : 100}%`;
  const [st, sp] = statusText(t);
  el.querySelector('.st').textContent = st;
  el.querySelector('.st').title = st;
  el.querySelector('.sp').textContent = sp;
  if (el.dataset.status !== t.status) {
    el.dataset.status = t.status;
    el.querySelector('.t-actions').innerHTML = transferActions(t);
  }
}

function updateTransfersChrome() {
  const all = [...state.transfers.values()];
  $('#transfers-empty').hidden = all.length > 0;
  $('#btn-clear').hidden = state.tab !== 'transfers' || !all.some((t) => !['waiting', 'active'].includes(t.status));
}

/** Dosya karşıya ulaştı: kişinin avatarına kâğıt uçar, halka yayılır, ✓ rozeti belirir. */
function deliveredFx(fp, title = '') {
  if (!fp || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const targets = [...document.querySelectorAll('.peer')].filter((el) => el.dataset.fp === fp)
    .map((el) => el.querySelector('.avatar-wrap .avatar')).filter(Boolean);
  if (state.openChat === fp && chatOpen()) targets.push($('#chat-avatar'));
  const icon = /\.(png|jpe?g|gif|webp|psd|svg)$/i.test(title) ? '🖼️' : /\.(mp4|mov|mkv|avi)$/i.test(title) ? '🎬' : title.includes('.') ? '📄' : '📁';
  for (const av of targets) {
    // Efekt avatarın kapsayıcısına, avatarın tam üstüne yerleşir.
    const host = av.parentElement;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.querySelector(':scope > .dlv-fx')?.remove();
    const fx = document.createElement('span');
    fx.className = 'dlv-fx';
    Object.assign(fx.style, { inset: 'auto', left: `${av.offsetLeft - 8}px`, top: `${av.offsetTop - 8}px`, width: `${av.offsetWidth + 16}px`, height: `${av.offsetHeight + 16}px` });
    fx.innerHTML = `<i class="ring"></i><i class="ring r2"></i><span class="doc">${icon}</span>${
      Array.from({ length: 8 }, (_, k) => `<i class="spark" style="--a:${k * 45}deg"></i>`).join('')}<span class="check">✓</span>`;
    host.appendChild(fx);
    av.classList.remove('dlv-bump');
    void av.offsetWidth;
    av.classList.add('dlv-bump');
    setTimeout(() => { fx.remove(); av.classList.remove('dlv-bump'); }, 3200);
  }
}

function onTransfer(t) {
  const prev = state.transfers.get(t.id);
  state.transfers.set(t.id, t);
  renderTransfer(t);
  updateTransfersChrome();
  refreshFileBubbles(t.id);
  officeOnTransfer(prev, t);
  if (prev?.status === t.status) return;
  if (t.status === 'done') {
    if (t.direction === 'receive') {
      toast(`"${t.title}" alındı · ${t.peerName}`, {
        type: 'success', action: 'Göster', timeout: 7000,
        onAction: () => api.invoke('reveal_path', { path: t.savePath }),
      });
    } else {
      toast(`"${t.title}" gönderildi → ${t.peerName}`, { type: 'success' });
      deliveredFx(state.peers.find((p) => p.id === t.peerId)?.fingerprint, t.title);
    }
  } else if (t.status === 'declined') {
    toast(t.error || `${t.peerName} gönderimi reddetti`, { type: 'error' });
  } else if (t.status === 'failed') {
    toast(`Aktarım başarısız: ${t.error || 'bilinmeyen hata'}`, { type: 'error', timeout: 7000 });
  }
}

$('#transfers').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  const el = e.target.closest('.transfer');
  if (!btn || !el) return;
  const t = state.transfers.get(el.dataset.id);
  if (!t) return;
  if (btn.dataset.act === 'cancel') call('cancel_transfer', { id: t.id });
  if (btn.dataset.act === 'reveal') call('reveal_path', { path: t.savePath });
  if (btn.dataset.act === 'retry') call('retry_transfer', { id: t.id }).catch(() => {});
  if (btn.dataset.act === 'pause') call('pause_transfer', { id: t.id }).catch(() => {});
  if (btn.dataset.act === 'remove') call('remove_transfer', { id: t.id }).then(setTransfers).catch(() => {});
});

$('#btn-clear').onclick = async () => {
  const ok = await confirmDialog('Aktarım geçmişi silinsin mi?',
    'Biten tüm gönderim ve alımlar listeden kaldırılır. Dosyalar silinmez.', 'Geçmişi temizle', true);
  if (!ok) return;
  const list = await call('clear_finished');
  setTransfers(list);
};

function setTransfers(list) {
  state.transfers = new Map(list.map((t) => [t.id, t]));
  $('#transfers').innerHTML = '';
  [...list].reverse().forEach(renderTransfer);
  updateTransfersChrome();
  officeTransfers();
}

// ───────────────────────────── Gelen istekler ─────────────────────────────

const responded = new Set();

function onIncoming(req) {
  req.receivedAt = Date.now();
  state.incoming.push(req);
  if (modalKind === 'incoming') return renderQueueNote();
  // Başka bir pencere açıksa (Toplu gönder, Ayarlar, PIN…) onu kapatıp içindekileri
  // kaybettirme: o pencere kapanınca istek gösterilir.
  if (modalKind) {
    toast(`${req.device.name} dosya göndermek istiyor`, { action: 'Göster', timeout: 10000, onAction: () => { closeModal(); showNextIncoming(); } });
    return;
  }
  showNextIncoming();
}

function onIncomingClosed({ requestId }) {
  const wasShown = state.incoming[0]?.requestId === requestId && modalKind === 'incoming';
  const req = state.incoming.find((r) => r.requestId === requestId);
  state.incoming = state.incoming.filter((r) => r.requestId !== requestId);
  if (req && !responded.has(requestId)) {
    toast(`${req.device.name} gönderimden vazgeçti veya süre doldu`, { type: 'info' });
  }
  responded.delete(requestId);
  if (wasShown) {
    closeModal();
    showNextIncoming();
  } else {
    renderQueueNote();
  }
}

let countdownTimer = null;

function renderQueueNote() {
  const note = $('#queue-note');
  const req = state.incoming[0];
  if (!note || !req) return;
  const left = Math.max(0, 120 - Math.floor((Date.now() - req.receivedAt) / 1000));
  const more = state.incoming.length - 1;
  note.textContent = `${left} sn içinde yanıt verin${more > 0 ? ` · ${more} istek daha bekliyor` : ''}`;
}

function showNextIncoming() {
  clearInterval(countdownTimer);
  const req = state.incoming[0];
  if (!req) return;
  const d = req.device;
  const fileRows = req.files.map((f) => `
    <div class="f">${ic.file}<span class="n" title="${esc(f.path)}">${esc(f.path)}</span><span class="s">${fmtBytes(f.size)}</span></div>`).join('');
  const more = req.fileCount - req.files.length;
  const m = openModal('incoming', `
    <div class="incoming-head">
      <div class="avatar" style="background:${grad(d.fingerprint)}">${face(d.fingerprint, d.name)}</div>
      <div>
        <h3>${esc(d.name)}</h3>
        <div class="muted small">${esc(req.ip)} · Kimlik <span class="fp">${esc(fpShort(d.fingerprint))}</span></div>
      </div>
    </div>
    ${EN // Cümle etiketlerle bölündüğü için sözlükle çevrilemiyor; İngilizcesi burada kurulur.
      ? `<p class="lead" translate="no">Wants to send <b>${req.fileCount === 1 ? '1 file' : `${req.fileCount} files`}</b> ${req.group ? `to the <b>${esc(req.group)}</b> group` : 'to you'}.</p>`
      : `<p class="lead">${req.group ? `<b>${esc(req.group)}</b> grubuna` : 'Size'} <b>${req.fileCount} dosya</b> göndermek istiyor.</p>`}
    <div class="summary"><span>${esc(req.title)}</span><span>${fmtBytes(req.total)}</span></div>
    <div class="file-list">${fileRows}${more > 0 ? `<div class="more">+ ${more} dosya daha</div>` : ''}</div>
    <label class="check"><input type="checkbox" id="trust-cb" /> <span>${esc(d.name)} gönderdiğinde bir daha sorma</span></label>
    <div class="foot">
      <span class="queue-note" id="queue-note"></span><span class="spacer"></span>
      <button class="btn ghost" data-r="decline">Reddet</button>
      <button class="btn" data-r="accept" autofocus>${ic.down}Kabul et</button>
    </div>`);
  renderQueueNote();
  countdownTimer = setInterval(renderQueueNote, 1000);
  m.querySelectorAll('[data-r]').forEach((b) => (b.onclick = async () => {
    const accept = b.dataset.r === 'accept';
    const trust = accept && m.querySelector('#trust-cb').checked;
    responded.add(req.requestId);
    state.incoming = state.incoming.filter((r) => r.requestId !== req.requestId);
    clearInterval(countdownTimer);
    closeModal();
    await api.invoke('respond_incoming', { requestId: req.requestId, accept, trust }).catch(() => {});
    showNextIncoming();
  }));
}

// ───────────────────────────── Ayarlar ─────────────────────────────

function limitOptions(current) {
  const values = [...new Set([0, 2, 5, 10, 25, 50, 100, current])].sort((a, b) => a - b);
  return values.map((v) => `<option value="${v}" ${v === current ? 'selected' : ''}>${v ? `${v} MB/sn` : 'Sınırsız'}</option>`).join('');
}

function showSettings() {
  const s = state.settings;
  const m = openModal('settings', `
    <h3>Ayarlar</h3>
    <p class="lead">Bu bilgisayarın ağda nasıl görüneceği ve gelen dosyaların nereye kaydedileceği.</p>
    <div class="field">
      <label>Profil resmi</label>
      <div class="avatar-edit">
        <div class="avatar" id="s-avatar" style="background:${grad(state.device?.fingerprint)}">${face(state.device?.fingerprint, s.deviceName)}</div>
        <div class="row">
          <button class="btn ghost small" id="s-avatar-pick">Kendi resmini seç</button>
          <button class="btn ghost small" id="s-avatar-remove" ${state.avatars.has(state.device?.fingerprint) ? '' : 'hidden'}>Kaldır</button>
        </div>
        <input type="file" id="s-avatar-file" accept="image/*" hidden />
      </div>
      <span class="help">Kendi resminizi seçin. Resim koymazsanız aşağıdaki çizimlerden seçtiğiniz görünür.</span>
      <div class="preset-grid" id="s-work-avatars">
        ${Array.from({ length: WORK_AVATARS }, (_, i) => i + 1).map((n) => `
          <button class="preset wa-pick ${workAvatarOf(state.device?.fingerprint) === n ? 'on' : ''}" data-wa="${n}" title="Profil resmi ${n}">${workAvatarSvg(n)}</button>`).join('')}
      </div>
    </div>
    <div class="field">
      <label for="s-name">Cihaz adı</label>
      <input class="input" id="s-name" maxlength="40" value="${esc(s.deviceName)}" autofocus />
      <span class="help">Diğer bilgisayarlarda bu isimle görünürsünüz.</span>
    </div>
    <div class="field">
      <label>İndirme klasörü</label>
      <div class="row">
        <input class="input path" id="s-dir" value="${esc(s.downloadDir)}" readonly />
        <button class="btn ghost small" id="s-dir-pick">Değiştir</button>
      </div>
    </div>
    <label class="check"><input type="checkbox" id="s-tray" ${s.closeToTray ? 'checked' : ''} />
      <span>Pencere kapatılınca sistem tepsisinde çalışmaya devam et<br><span class="muted small">Kapalıyken de dosya alabilmek için önerilir.</span></span></label>
    ${IS_MAC ? '' : `<label class="check"><input type="checkbox" id="s-autostart" ${s.autostart !== false ? 'checked' : ''} />
      <span>Bilgisayar açılınca Nearby'ı başlat<br><span class="muted small">Tepside sessizce açılır; size bırakılan mesaj ve dosyalar bilgisayar açılır açılmaz gelir.</span></span></label>`}
    <hr class="sep" />
    <div class="field">
      <label>Renk teması</label>
      <div class="theme-row" id="s-themes">${THEMES.map((t) => `
        <button class="swatch ${t.id === (s.theme || 'mor') ? 'on' : ''}" data-theme="${t.id}" title="${esc(t.name)}"
          style="background:linear-gradient(135deg, ${t.a}, ${t.b})"></button>`).join('')}</div>
    </div>
    <div class="field">
      <label for="s-appearance">Görünüm</label>
      <select class="input" id="s-appearance">
        ${[['system', 'Sistemle aynı'], ['light', 'Açık'], ['dark', 'Koyu']].map(([v, l]) => `<option value="${v}" ${(s.appearance || 'system') === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div class="field">
      <label for="s-lang">Dil / Language</label>
      <select class="input" id="s-lang" translate="no">
        ${[['auto', LANG === 'en' ? 'Automatic (system language)' : 'Otomatik (sistem dili)'], ['tr', 'Türkçe'], ['en', 'English']].map(([v, l]) => `<option value="${v}" ${langChoice() === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <hr class="sep" />
    <div class="field">
      <label>Uygulama kilidi</label>
      <span class="help">${state.lock?.hasPin
        ? 'Açılışta 4 haneli PIN sorulur. Üst çubuktaki kilit düğmesiyle istediğiniz an kilitleyebilirsiniz.'
        : 'İsterseniz açılışta 4 haneli bir PIN sorulsun. PIN unutulursa kilit ekranından sıfırlanabilir; bu durumda mesajlar ve aktarım geçmişi silinir.'}</span>
      <div class="row">
        ${state.lock?.hasPin
          ? '<button class="btn ghost small" id="s-pin-change">PIN\'i değiştir</button><button class="btn ghost small" id="s-pin-remove">PIN\'i kaldır</button>'
          : '<button class="btn soft small" id="s-pin-set">PIN belirle</button>'}
      </div>
    </div>
    <div class="field">
      <label for="s-autolock">Otomatik kilit</label>
      <select class="input" id="s-autolock" ${state.lock?.hasPin ? '' : 'disabled'}>
        ${[[0, 'Kapalı'], [1, '1 dakika işlem yapılmazsa'], [5, '5 dakika işlem yapılmazsa'], [15, '15 dakika işlem yapılmazsa'], [30, '30 dakika işlem yapılmazsa'], [60, '1 saat işlem yapılmazsa']]
          .map(([v, l]) => `<option value="${v}" ${(s.lockMinutes || 0) === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <hr class="sep" />
    <div class="field">
      <label for="s-limit">Gönderim hız sınırı</label>
      <select class="input" id="s-limit">${limitOptions(s.speedLimitMb || 0)}</select>
      <span class="help">Büyük gönderimler ağı tıkamasın diye bu bilgisayarın toplam gönderim hızını sınırlar. Alım hızı etkilenmez.</span>
    </div>
    <label class="check" ${IS_MAC ? 'style="display:none"' : ''}><input type="checkbox" id="s-shell" ${s.shellMenu !== false ? 'checked' : ''} />
      <span>Gezgin'de sağ tık menüsüne "Nearby ile gönder" ekle<br><span class="muted small">Dosya ve klasörlere sağ tıklayıp doğrudan gönderin. Windows 11'de "Diğer seçenekleri göster" altında; çok sayıda dosya için "Gönder" menüsünde de bulunur.</span></span></label>
    <label class="check"><input type="checkbox" id="s-hotkeys" ${s.hotkeys !== false ? 'checked' : ''} />
      <span>Genel kısayollar<br><span class="muted small"><b>${K('Ctrl+Shift+Boşluk')}</b>: hangi programda olursanız olun hızlı gönderim · <b>${K('Ctrl+Shift+PrtSc')}</b>: ekran görüntüsü al, üzerine çiz, gönder. Uygulama içinde <b>${K('Ctrl+K')}</b> de hızlı gönderimi açar. Başka bir programın kısayoluyla çakışırsa kapatın.</span></span></label>
    <label class="check"><input type="checkbox" id="s-compress" ${s.compress !== false ? 'checked' : ''} />
      <span>Uygun dosyaları sıkıştırarak gönder<br><span class="muted small">Metin, log, CSV, kaynak kod gibi dosyalar özellikle Wi-Fi'da birkaç kat hızlı gider. Zip, video, fotoğraf gibi zaten sıkıştırılmış dosyalar olduğu gibi gider. Karşı tarafta Nearby'ın güncel sürümü olmalı.</span></span></label>
    <hr class="sep" />
    <div class="field">
      <label>Güvenilir cihazlar</label>
      <span class="help">Bu cihazlardan gelen dosyalar onay sorulmadan kabul edilir.</span>
      <div class="trusted-list" id="s-trusted">
        ${s.trusted.length ? s.trusted.map((t) => `
          <div class="t"><span class="badge trusted">${ic.shield}</span><span class="n">${esc(t.name)}</span>
          <span class="fp">${esc(fpShort(t.fingerprint))}</span>
          <button class="icon-btn sm" data-fp="${esc(t.fingerprint)}" data-name="${esc(t.name)}" title="Güveni kaldır">${ic.trash}</button></div>`).join('')
        : '<span class="muted small">Henüz yok. Gelen istek penceresinde “bir daha sorma” seçeneğiyle ekleyebilirsiniz.</span>'}
      </div>
    </div>
    <div class="field">
      <label>Engellenen cihazlar</label>
      <span class="help">Bu cihazlardan gelen mesaj ve dosyalar otomatik olarak reddedilir.</span>
      <div class="trusted-list" id="s-blocked">
        ${(s.blocked || []).length ? s.blocked.map((t) => `
          <div class="t"><span class="badge blocked">${ic.ban}</span><span class="n">${esc(t.name)}</span>
          <span class="fp">${esc(fpShort(t.fingerprint))}</span>
          <button class="btn ghost small" data-bfp="${esc(t.fingerprint)}" data-name="${esc(t.name)}">Engeli kaldır</button></div>`).join('')
        : '<span class="muted small">Engellenen cihaz yok.</span>'}
      </div>
    </div>
    <hr class="sep" />
    <div class="field">
      <label>Özetim</label>
      <div class="version-row">
        <button class="btn small" id="s-recap-year">✨ ${new Date().getFullYear()} özetim</button>
        <button class="btn ghost small" id="s-recap-week">Geçen haftanın özeti</button>
      </div>
      <label class="check"><input type="checkbox" id="s-recap-weekly" ${weeklyRecapOn() ? 'checked' : ''} /> <span>Her hafta başında haftalık özeti göster (atlanabilir)</span></label>
      <span class="help">Dosya ve mesaj alışkanlıklarından animasyonlu bir özet. Yalnızca bu bilgisayarda hesaplanır, kimseyle paylaşılmaz.</span>
    </div>
    ${IS_LINUX ? '' : `<div class="field">
      <label>Ekran kenarı bırakma alanı</label>
      <label class="check"><input type="checkbox" id="s-dock" ${dockPrefs().enabled ? 'checked' : ''} />
        <span>Ekranın kenarında ince bir şerit göster<br><span class="muted small">Herhangi bir yerden dosyayı şeride sürükleyin, açılan kişilerden birinin üstüne bırakın.</span></span></label>
      <div class="seg small" id="s-dock-side">
        <button data-side="left" class="${dockPrefs().side === 'left' ? 'on' : ''}">Sol kenar</button>
        <button data-side="right" class="${dockPrefs().side === 'right' ? 'on' : ''}">Sağ kenar</button>
      </div>
    </div>`}
    <hr class="sep" />
    <div class="field">
      <label>Güncellemeler</label>
      <div class="version-row">
        <span>Kullandığınız sürüm: <span class="v">v${esc(state.update?.current || '')}</span></span>
        ${state.update?.ready ? `<span class="badge trusted">v${esc(state.update.ready)} kurulmaya hazır</span>`
          : state.update?.available ? `<span class="badge manual">v${esc(state.update.available)} var</span>` : ''}
        <span class="spacer" style="flex:1"></span>
        ${state.update?.available && state.update?.platform ? '<button class="btn small" id="s-update-now">Güncelle</button>' : ''}
        <button class="btn ghost small" id="s-notes">Yenilikler</button>
        <button class="btn ghost small" id="s-import">Güncelleme paketi yükle</button>
      </div>
      <label class="check"><input type="checkbox" id="s-update-online" ${s.updateOnline !== false ? 'checked' : ''} />
        <span>Yeni sürümü internetten (GitHub) denetle<br><span class="muted small">İnternete bağlıysa imzalı paketi indirip ağdaki Nearby'lara da yayar. Kapalıyken güncellemeler yalnızca ağdaki diğer cihazlardan gelir.</span></span></label>
      <span class="help">Yeni sürüm görülünce size sorulur; siz "Güncelle" demeden hiçbir şey kurulmaz. Paketler yalnızca yayıncının dijital imzası doğrulanırsa kabul edilir.
        <span>${updateServingText()}</span></span>
    </div>
    <hr class="sep" />
    <div class="muted small">
      Bu cihazın kimliği: <span class="fp">${esc(fpShort(state.device?.fingerprint))}</span><br>
      Adres: ${esc(state.ips.join(', ') || '—')} · Port ${esc(state.device?.port)}
    </div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="s-save">Kaydet</button>
    </div>`);
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#s-dir-pick').onclick = async () => {
    const dir = await api.pick({ directory: true, multiple: false, defaultPath: s.downloadDir, title: 'İndirme klasörünü seçin' });
    if (dir) m.querySelector('#s-dir').value = Array.isArray(dir) ? dir[0] : dir;
  };
  m.querySelectorAll('#s-trusted [data-fp]').forEach((b) => (b.onclick = async () => {
    state.settings = await call('set_trusted', { fingerprint: b.dataset.fp, name: b.dataset.name, trusted: false });
    b.closest('.t').remove();
  }));
  const fileInput = m.querySelector('#s-avatar-file');
  const applyAvatar = async (makeUrl) => {
    try {
      const url = await makeUrl();
      await call('set_avatar', { dataUrl: url });
      state.avatars.set(state.device.fingerprint, url);
      m.querySelector('#s-avatar').innerHTML = face(state.device.fingerprint, state.settings.deviceName);
      m.querySelector('#s-avatar-remove').hidden = false;
      renderMe();
      toast('Profil resmi güncellendi', { type: 'success' });
    } catch (e) {
      toast(String(e?.message || e), { type: 'error' });
    }
  };
  m.querySelector('#s-work-avatars')?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wa]');
    if (!b) return;
    try {
      state.settings = await call('update_settings', { workAvatar: Number(b.dataset.wa) });
    } catch { return; /* toast gösterildi */ }
    m.querySelectorAll('#s-work-avatars [data-wa]').forEach((x) => x.classList.toggle('on', x === b));
    m.querySelector('#s-avatar').innerHTML = face(state.device.fingerprint, state.settings.deviceName);
    renderMe();
  });
  if (fileInput) {
  m.querySelector('#s-avatar-pick').onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) applyAvatar(() => squareImage(file, 192));
  };
  m.querySelector('#s-avatar-remove').onclick = async () => {
    await call('remove_avatar');
    state.avatars.delete(state.device.fingerprint);
    m.querySelector('#s-avatar').innerHTML = face(state.device.fingerprint, state.settings.deviceName);
    m.querySelector('#s-avatar-remove').hidden = true;
    renderMe();
  };
  }
  m.querySelector('#s-notes').onclick = () => { closeModal(); showReleaseNotes(); };
  m.querySelector('#s-recap-year').onclick = () => openRecapKind('year');
  m.querySelector('#s-recap-week').onclick = () => openRecapKind('week');
  m.querySelector('#s-recap-weekly').onchange = (e) => lsSet(RECAP_WEEKLY_KEY, e.target.checked ? 'on' : 'off');
  m.querySelector('#s-dock')?.addEventListener('change', (e) => { lsSet(DOCK_ON_KEY, e.target.checked ? 'on' : 'off'); applyDock(); });
  m.querySelector('#s-dock-side')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-side]');
    if (!b) return;
    lsSet(DOCK_SIDE_KEY, b.dataset.side);
    m.querySelectorAll('#s-dock-side button').forEach((x) => x.classList.toggle('on', x === b));
    applyDock();
  });
  m.querySelector('#s-update-now')?.addEventListener('click', () => { closeModal(); startUpdate(); });
  m.querySelector('#s-import').onclick = async () => {
    const file = await api.pick({ multiple: false, directory: false, title: 'Nearby güncelleme paketi', filters: [{ name: 'Nearby güncellemesi', extensions: ['nbupdate'] }] });
    if (!file) return;
    closeModal();
    importUpdate(Array.isArray(file) ? file[0] : file);
  };
  m.querySelectorAll('#s-blocked [data-bfp]').forEach((b) => (b.onclick = async () => {
    state.settings = await call('set_blocked', { fingerprint: b.dataset.bfp, name: b.dataset.name, blocked: false });
    b.closest('.t').remove();
    renderChatHead();
  }));
  const save = async () => {
    try {
      state.settings = await call('update_settings', {
        deviceName: m.querySelector('#s-name').value,
        downloadDir: m.querySelector('#s-dir').value,
        closeToTray: m.querySelector('#s-tray').checked,
        compress: m.querySelector('#s-compress').checked,
        shellMenu: m.querySelector('#s-shell').checked,
        hotkeys: m.querySelector('#s-hotkeys').checked,
        updateOnline: m.querySelector('#s-update-online').checked,
        autostart: m.querySelector('#s-autostart')?.checked,
        speedLimitMb: Number(m.querySelector('#s-limit').value),
        theme: m.querySelector('.swatch.on')?.dataset.theme || 'mor',
        appearance: m.querySelector('#s-appearance').value,
        lockMinutes: Number(m.querySelector('#s-autolock').value),
      });
      applyTheme(state.settings);
      const lang = m.querySelector('#s-lang').value;
      if (lang !== langChoice()) {
        // Dil değişince arayüz baştan kurulur; yerel menüler de yeni dile geçer.
        setLangChoice(lang);
        location.reload();
        return;
      }
      renderMe();
      closeModal();
      toast('Ayarlar kaydedildi', { type: 'success' });
    } catch { /* toast gösterildi */ }
  };
  m.querySelector('#s-save').onclick = save;
  m.querySelector('#s-name').addEventListener('keydown', (e) => e.key === 'Enter' && save());
  // Tema: tıklayınca önizlenir; kaydedilmezse pencere kapanınca eskisine döner.
  const preview = () => applyTheme({ theme: m.querySelector('.swatch.on')?.dataset.theme, appearance: m.querySelector('#s-appearance').value });
  m.querySelector('#s-themes').addEventListener('click', (e) => {
    const b = e.target.closest('.swatch');
    if (!b) return;
    m.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('on', x === b));
    preview();
  });
  m.querySelector('#s-appearance').onchange = preview;
  modalOnClose = () => applyTheme(state.settings);
  m.querySelector('#s-pin-set')?.addEventListener('click', () => showPinSetup('set'));
  m.querySelector('#s-pin-change')?.addEventListener('click', () => showPinSetup('change'));
  m.querySelector('#s-pin-remove')?.addEventListener('click', () => showPinSetup('remove'));
}

// ───────────────────────────── Renk temaları ─────────────────────────────

const THEMES = [
  { id: 'mor', name: 'Mor', a: '#5b4fd1', b: '#7a6fe0' },
  { id: 'okyanus', name: 'Okyanus', a: '#2160d8', b: '#3b7bea' },
  { id: 'orman', name: 'Orman', a: '#17804c', b: '#22a062' },
  { id: 'gunbatimi', name: 'Gün batımı', a: '#cf5419', b: '#e8732f' },
  { id: 'gul', name: 'Gül', a: '#c62f66', b: '#de4f82' },
  { id: 'grafit', name: 'Grafit', a: '#3c4352', b: '#586172' },
];

function applyTheme(s) {
  const root = document.documentElement;
  const theme = THEMES.some((t) => t.id === s?.theme) ? s.theme : 'mor';
  const mode = ['light', 'dark'].includes(s?.appearance) ? s.appearance : 'system';
  if (theme === 'mor') delete root.dataset.theme; else root.dataset.theme = theme;
  if (mode === 'system') delete root.dataset.mode; else root.dataset.mode = mode;
  try { localStorage.setItem('ff-theme', JSON.stringify({ theme, appearance: mode })); } catch { /* yok say */ }
}
// Ayarlar yüklenmeden önce son temayı uygula (açılışta renk sıçramasın).
try { applyTheme(JSON.parse(localStorage.getItem('ff-theme') || 'null')); } catch { /* yok say */ }

// ───────────────────────────── Uygulama kilidi ─────────────────────────────

const lockUi = { pin: '', busy: false, timer: null };
const lockVisible = () => !$('#lock-screen').hidden;

function renderPinDots() {
  $('#pin-input').value = lockUi.pin;
  $('#pin-dots').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < lockUi.pin.length));
}

function showLock() {
  closeEmoji();
  closeViewer(); // kilitliyken resim görünmesin
  officeState.mod?.stop(); // kilit ekranının arkasında 3B çizim sürmesin
  lockUi.pin = '';
  renderPinDots();
  $('#pin-err').textContent = '';
  $('#lock-screen').hidden = false;
  $('#lock-forgot-box')?.remove();
  $('#pin-pad').hidden = false;
  setTimeout(() => $('#pin-input').focus(), 50);
}

function waitRetry(seconds) {
  clearInterval(lockUi.timer);
  let left = seconds;
  const pad = $('#pin-pad').querySelectorAll('button');
  const tick = () => {
    pad.forEach((b) => (b.disabled = left > 0));
    $('#pin-err').textContent = left > 0 ? `Çok fazla yanlış deneme. ${left} sn bekleyin` : '';
    if (left-- <= 0) clearInterval(lockUi.timer);
  };
  tick();
  lockUi.timer = setInterval(tick, 1000);
}

async function submitPin() {
  if (lockUi.busy) return;
  lockUi.busy = true;
  const pin = lockUi.pin;
  try {
    await api.invoke('unlock_app', { pin });
    state.lock = { ...(state.lock || {}), locked: false };
    $('#lock-screen').hidden = true;
    lastActivity = Date.now();
    if (officeOpen()) officeState.mod?.start();
    if (!state.booted) init().catch((e) => toast(`Başlatılamadı: ${e}`, { type: 'error', timeout: 15000 }));
  } catch (e) {
    lockUi.pin = '';
    renderPinDots();
    const dots = $('#pin-dots');
    dots.classList.remove('shake');
    void dots.offsetWidth;
    dots.classList.add('shake');
    const ls = await api.invoke('lock_state').catch(() => null);
    if (ls?.retryAfter > 0) waitRetry(ls.retryAfter);
    else $('#pin-err').textContent = String(e);
  } finally {
    lockUi.busy = false;
  }
}

function pinKey(k) {
  if (lockUi.busy || $('#pin-pad').hidden) return;
  if ([...$('#pin-pad').querySelectorAll('button')].some((b) => b.disabled)) return;
  if (k === 'back') lockUi.pin = lockUi.pin.slice(0, -1);
  else if (/^\d$/.test(k) && lockUi.pin.length < 4) lockUi.pin += k;
  $('#pin-err').textContent = '';
  renderPinDots();
  if (lockUi.pin.length === 4) submitPin();
}

// Yapıştırma / ekran klavyesi gibi tuş olayı üretmeyen girişler.
$('#pin-input').addEventListener('input', () => {
  const digits = $('#pin-input').value.replace(/\D/g, '').slice(0, 4);
  if (lockUi.busy || digits === lockUi.pin) return;
  lockUi.pin = digits;
  $('#pin-err').textContent = '';
  renderPinDots();
  if (lockUi.pin.length === 4) submitPin();
});

$('#pin-pad').addEventListener('click', (e) => {
  const b = e.target.closest('[data-k]');
  if (b) pinKey(b.dataset.k);
});
// Kilitliyken klavye yalnızca PIN girer; diğer kısayollar (Esc vb.) çalışmaz.
window.addEventListener('keydown', (e) => {
  if (!lockVisible()) return;
  e.stopImmediatePropagation();
  if (/^\d$/.test(e.key)) pinKey(e.key);
  else if (e.key === 'Backspace') pinKey('back');
  if (e.key !== 'Tab') e.preventDefault();
}, true);

$('#pin-forgot').onclick = () => {
  $('#pin-pad').hidden = true;
  const box = document.createElement('div');
  box.id = 'lock-forgot-box';
  box.innerHTML = `
    <p class="muted small">PIN sıfırlanırsa bu bilgisayardaki <b>tüm mesajlar ve aktarım geçmişi silinir</b>. Grup üyelikleri, ortak klasörler ve indirilmiş dosyalar kalır.</p>
    <div class="row" style="justify-content:center">
      <button class="btn ghost small" id="forgot-no">Vazgeç</button>
      <button class="btn danger small" id="forgot-yes">Sil ve PIN'i kaldır</button>
    </div>`;
  $('#pin-forgot').before(box);
  box.querySelector('#forgot-no').onclick = () => { box.remove(); $('#pin-pad').hidden = false; };
  box.querySelector('#forgot-yes').onclick = async () => {
    await api.invoke('forget_pin').catch(() => {});
    location.reload();
  };
};

$('#btn-lock').onclick = async () => {
  if (!state.lock?.hasPin) return showPinSetup('set', true);
  try {
    await call('lock_app');
    state.lock.locked = true;
    showLock();
  } catch { /* toast gösterildi */ }
};

function updateLockButton() {
  $('#btn-lock').title = state.lock?.hasPin ? 'Uygulamayı kilitle' : 'Uygulama kilidi (PIN belirleyin)';
}

// PIN belirleme / değiştirme / kaldırma penceresi.
function showPinSetup(mode, lockAfter = false) {
  const needCurrent = mode !== 'set';
  const needNew = mode !== 'remove';
  const title = { set: 'PIN belirle', change: 'PIN\'i değiştir', remove: 'PIN\'i kaldır' }[mode];
  const digits = (id, ph) => `<input class="input" id="${id}" type="password" inputmode="numeric" maxlength="4" placeholder="${ph}" autocomplete="off" />`;
  const m = openModal('pin', `
    <h3>${title}</h3>
    <p class="lead">${mode === 'remove' ? 'Uygulama artık açılışta PIN sormayacak.' : 'Uygulama açılırken ve kilitlediğinizde bu 4 haneli PIN sorulur. Unutursanız kilit ekranından sıfırlayabilirsiniz; bu durumda mesajlar ve aktarım geçmişi silinir.'}</p>
    <div class="pin-fields">
      ${needCurrent ? digits('p-cur', 'Mevcut PIN') : ''}
      ${needNew ? digits('p-new', 'Yeni PIN') + digits('p-new2', 'Tekrar') : ''}
    </div>
    <div class="err" id="p-err"></div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn ${mode === 'remove' ? 'danger' : ''}" id="p-go">${mode === 'remove' ? 'Kaldır' : 'Kaydet'}</button>
    </div>`);
  m.querySelectorAll('input').forEach((i) => i.addEventListener('input', () => { i.value = i.value.replace(/\D/g, '').slice(0, 4); }));
  setTimeout(() => m.querySelector('input')?.focus(), 30);
  m.querySelector('[data-close]').onclick = closeModal;
  const go = async () => {
    const val = (id) => m.querySelector(`#${id}`)?.value || '';
    const err = (t) => { m.querySelector('#p-err').textContent = t; };
    if (needNew && !/^\d{4}$/.test(val('p-new'))) return err('PIN 4 rakamdan oluşmalı');
    if (needNew && val('p-new') !== val('p-new2')) return err('PIN\'ler aynı değil');
    try {
      state.lock = await api.invoke('set_app_pin', { pin: needNew ? val('p-new') : null, current: needCurrent ? val('p-cur') : null });
      updateLockButton();
      closeModal();
      toast(mode === 'remove' ? 'PIN kaldırıldı' : 'PIN kaydedildi', { type: 'success' });
      if (lockAfter) $('#btn-lock').click();
    } catch (e) {
      err(String(e));
    }
  };
  m.querySelector('#p-go').onclick = go;
  m.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.key === 'Enter' && go()));
}

// Otomatik kilit: ayardaki süre boyunca fare/klavye hareketi yoksa.
let lastActivity = Date.now();
['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((ev) =>
  window.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true, capture: true }));
setInterval(async () => {
  const mins = state.settings?.lockMinutes || 0;
  if (!mins || !state.lock?.hasPin || lockVisible()) return;
  if (Date.now() - lastActivity >= mins * 60000) {
    try {
      await api.invoke('lock_app');
      state.lock.locked = true;
      showLock();
    } catch { /* yok say */ }
  }
}, 10000);
$('#btn-settings').onclick = showSettings;
// Ada tıklamak durum menüsünü açar (Ayarlar: dişli düğmesi ya da menünün altı).
$('#btn-downloads').onclick = () => call('open_path', { path: state.settings.downloadDir });

function showWelcome() {
  const m = openModal('welcome', `
    <div class="incoming-head">
      <div class="logo big" aria-hidden="true">
        <svg viewBox="8 8 48 48"><g fill="none" stroke-linecap="round" stroke-width="4.5"><path class="lg-w2" d="M26.5 17.3A17 17 0 0 1 26.5 46.7M37.5 17.3A17 17 0 0 0 37.5 46.7" stroke="#a49bf5"/><path class="lg-w1" d="M23 23.3A10 10 0 0 1 23 40.7M41 23.3A10 10 0 0 0 41 40.7" stroke="#5b4fd1"/></g><circle class="lg-dl" cx="16" cy="32" r="5.5" fill="#5b4fd1"/><circle class="lg-dr" cx="48" cy="32" r="5.5" fill="#5b4fd1"/></svg>
      </div>
      <div><h3>Nearby'a hoş geldiniz</h3><div class="muted small">Yerel ağda hızlı ve şifreli paylaşım</div></div>
    </div>
    <p class="lead">Aynı ağdaki bilgisayarlar birbirini otomatik bulur. Dosyalar internete çıkmadan, şifreli olarak doğrudan karşı bilgisayara gider.</p>
    <div class="field">
      <label for="w-name">Diğerleri sizi hangi isimle görsün?</label>
      <input class="input" id="w-name" maxlength="40" value="${esc(state.settings.deviceName)}" autofocus />
      <div class="err" id="w-err"></div>
    </div>
    <div class="foot"><button class="btn" id="w-go">Başla</button></div>`);
  const go = async () => {
    const name = m.querySelector('#w-name').value.trim();
    if (!name) { m.querySelector('#w-err').textContent = 'Lütfen bir isim girin'; return; }
    state.settings = await call('update_settings', { deviceName: name, onboarded: true });
    renderMe();
    closeModal();
  };
  m.querySelector('#w-go').onclick = go;
  m.querySelector('#w-name').addEventListener('keydown', (e) => e.key === 'Enter' && go());
}

// ───────────────────────────── Mesajlaşma ─────────────────────────────
// Güvenlik: mesaj metni her zaman `esc()`/textContent ile basılır (HTML yorumlanmaz). Bağlantılar
// yalnızca http(s)/www olarak tanınır ve arka uçtaki `open_url` ile tarayıcıda açılır (bkz.
// `messageBody`). Arka uç ayrıca görünmez/yön değiştiren karakterleri temizler.

const unreadOf = (fp) => state.chats.get(fp)?.unread || 0;
const peerByFp = (fp) => state.peers.find((p) => p.fingerprint === fp);
const isBlocked = (fp) => !!state.settings?.blocked?.some((b) => b.fingerprint === fp);
// 3B görünüm açıkken sohbet görünmez (okunmuş sayılmamalı).
const chatOpen = () => !!state.openChat && !$('#chat-view').hidden && !officeOpen();

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tab-transfers').hidden = tab !== 'transfers';
  $('#tab-chats').hidden = tab !== 'chats';
  $('#tab-shares').hidden = tab !== 'shares';
  $('#tab-polls').hidden = tab !== 'polls';
  updateTransfersChrome();
}
document.querySelectorAll('.tab').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));

function dayLabel(ms) {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Bugün';
  if (d.toDateString() === yesterday.toDateString()) return 'Dün';
  return d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
}

function shortTime(ms) {
  const label = dayLabel(ms);
  if (label === 'Bugün') return fmtTime(ms);
  if (label === 'Dün') return t('Dün');
  return new Date(ms).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
}

function renderConvs() {
  const list = [...state.chats.values()].sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0));
  // Genel arama açıkken liste yerine sonuçlar görünür.
  const searching = gsearch.q.length >= 2;
  $('#convs-empty').hidden = searching || list.length > 0;
  $('#convs').hidden = searching || list.length === 0;
  $('#convs').innerHTML = list.map((c) => {
    const g = c.group;
    const online = !g && !!peerByFp(c.fingerprint);
    const lastText = c.last ? (c.last.deleted ? '🚫 Bu mesaj silindi' : c.last.text.replace(/\s+/g, ' ')) : '';
    const who = !c.last || c.last.system ? '' : c.last.outgoing ? 'Siz: ' : c.last.senderName ? `${c.last.senderName}: ` : '';
    // Kullanıcının yazdığı metin çevrilmesin; sistem mesajları ve “Siz:” çevrilsin.
    const last = c.last && !c.last.system && !c.last.deleted
      ? `${who ? `<span>${esc(who.trim())}</span> ` : ''}<span translate="no">${esc(lastText)}</span>`
      : esc(lastText);
    const avatar = g
      ? `<div class="avatar group" style="background:${grad(c.fingerprint)}">${ic.users}</div>`
      : `<div class="avatar" style="background:${grad(c.fingerprint)}">${face(c.fingerprint, c.name)}</div>`;
    const extra = g ? (c.left ? '<span class="c-count">· ayrıldınız</span>' : `<span class="c-count">· ${g.members.length} kişi</span>`) : '';
    return `
      <div class="conv ${c.unread ? 'unread' : ''} ${c.left ? 'left' : ''}" data-fp="${esc(c.fingerprint)}">
        ${avatar}
        <div class="c-name">${online ? '<span class="online-dot" title="Çevrimiçi"></span>' : ''}<span>${esc(c.name)}</span>${extra}</div>
        <div class="c-time">${c.last ? esc(shortTime(c.last.at)) : ''}</div>
        <div class="c-last">${typingText(c.fingerprint) ? `<span class="typing">${esc(typingText(c.fingerprint))}</span>` : last}</div>
        <div>${c.unread ? `<span class="dot-badge">${c.unread}</span>` : ''}</div>
      </div>`;
  }).join('');
  const total = list.reduce((s, c) => s + (c.unread || 0), 0);
  $('#chat-badge').hidden = total === 0;
  $('#chat-badge').textContent = total > 99 ? '99+' : total;
}
$('#convs').addEventListener('click', (e) => {
  const el = e.target.closest('.conv');
  if (el) openChat(el.dataset.fp);
});

async function openChat(fp, name) {
  if (officeOpen()) closeOffice();
  if (state.openChat !== fp) resetChatExtras();
  closeEmoji();
  closeViewer();
  if (!state.chats.has(fp)) {
    state.chats.set(fp, { fingerprint: fp, name: name || peerByFp(fp)?.name || 'Cihaz', unread: 0, last: null });
  }
  state.openChat = fp;
  // Ortak klasör / oylama ekranı açıksa kapat (aynı paneli kullanırlar).
  state.openShare = null;
  $('#share-view').hidden = true;
  state.openPoll = null;
  $('#poll-view').hidden = true;
  $('#chat-view').hidden = false;
  $('#composer').value = '';
  autoGrow();
  renderChatHead();
  $('#messages').innerHTML = '';
  const hist = await api.invoke('chat_history', { fingerprint: fp }).catch(() => []);
  if (state.openChat !== fp) return;
  state.history.set(fp, hist);
  renderMessages(true);
  markRead(fp);
  if (!$('#composer').disabled) $('#composer').focus();
}

function closeChat() {
  closeViewer();
  resetChatExtras();
  state.openChat = null;
  $('#chat-view').hidden = true;
  setTab('chats');
  renderConvs();
}
$('#chat-back').onclick = closeChat;

function markRead(fp) {
  if (lockVisible()) return; // kilitliyken görülmemiş mesajlar okundu sayılmaz
  const c = state.chats.get(fp);
  if (!c?.unread) return;
  c.unread = 0;
  api.invoke('chat_mark_read', { fingerprint: fp }).catch(() => {});
  renderConvs();
  renderPeers();
}
window.addEventListener('focus', () => { if (chatOpen()) markRead(state.openChat); });

const myFp = () => state.device?.fingerprint;
const groupOf = (key) => state.chats.get(key)?.group || null;

// "Yazıyor…": sohbet anahtarı → { name, fp, until }
const typingText = (key) => {
  const t = state.typing?.get(key);
  if (!t || t.until < Date.now()) return '';
  return groupOf(key) ? `${t.name} yazıyor…` : 'yazıyor…';
};

function onTyping({ key, fingerprint, name }) {
  state.typing ||= new Map();
  state.typing.set(key, { name, fp: fingerprint, until: Date.now() + 6000 });
  officeState.mod?.typing(fingerprint);
  renderChatHead();
  renderConvs();
  setTimeout(() => { renderChatHead(); renderConvs(); }, 6100);
}

function renderChatHead() {
  renderChatHeadBase();
  const t = state.openChat && typingText(state.openChat);
  if (t) $('#chat-status').innerHTML = `<span class="typing">${esc(t)}</span>`;
}

function renderChatHeadBase() {
  const fp = state.openChat;
  if (!fp) return;
  const conv = state.chats.get(fp);
  const g = conv?.group;
  $('#chat-members').hidden = !g;
  $('#chat-leave').hidden = !g || conv.left;
  $('#chat-block').hidden = !!g;
  if (g) {
    const av = $('#chat-avatar');
    av.className = 'avatar sm group';
    av.style.background = grad(fp);
    av.innerHTML = ic.users;
    $('#chat-name').textContent = conv.name;
    const online = g.members.filter((m) => m.fingerprint !== myFp() && peerByFp(m.fingerprint)).length;
    const st = $('#chat-status');
    st.className = 'chat-status';
    st.textContent = conv.left
      ? (g.deleted ? 'Grup silindi' : 'Bu grubun üyesi değilsiniz')
      : `${g.members.length} kişi · ${online} çevrimiçi`;
    $('#chat-leave').title = g.admin === myFp() ? 'Grubu herkes için sil' : 'Gruptan ayrıl';
    const canSend = !conv.left && !g.deleted;
    const ta = $('#composer');
    ta.disabled = !canSend;
    $('#chat-attach').disabled = !canSend;
    $('#chat-emoji').disabled = !canSend;
    if (!canSend) closeEmoji();
    ta.placeholder = canSend ? 'Gruba mesaj yazın… (@ ile birinden bahsedin)' : 'Bu gruba mesaj gönderemezsiniz';
    $('#chat-send').disabled = !canSend || !ta.value.trim();
    $('#chat-shot').disabled = !canSend;
    $('#chat-attach').title = 'Dosya gönder (ya da dosyaları sohbete sürükleyin)';
    if (chatx.edit) ta.disabled = false;
    updateComposerNote();
    return;
  }
  $('#chat-avatar').className = 'avatar sm';
  const peer = peerByFp(fp);
  const name = peer?.name || state.chats.get(fp)?.name || '';
  const blocked = isBlocked(fp);
  const av = $('#chat-avatar');
  av.style.background = grad(fp);
  av.innerHTML = face(fp, name);
  $('#chat-name').textContent = name;
  const st = $('#chat-status');
  st.className = `chat-status${peer && !blocked ? ' on' : ''}`;
  st.innerHTML = blocked ? 'Engellendi' : peer
    ? `<span class="online-dot st-${esc(peer.status || 'ok')}"></span>${peer.status ? `${statusOf(peer.status).icon} ${esc(statusOf(peer.status).label)}` : 'Çevrimiçi'} · ${esc(peer.ip)}`
    : `<span class="online-dot off"></span>Çevrimdışı · ${esc(seenAgo(people.known[fp]?.lastSeen))}`;
  const bb = $('#chat-block');
  bb.innerHTML = ic.ban;
  bb.classList.toggle('on', blocked);
  bb.title = blocked ? 'Engeli kaldır' : 'Engelle (bu cihazdan mesaj ve dosya alma)';
  // Çevrimdışı kişiye de mesaj yazılır ve dosya bırakılır: kişi açılınca kendiliğinden gider.
  const canSend = !blocked;
  const live = !!peer && !blocked;
  const ta = $('#composer');
  ta.disabled = !canSend;
  $('#chat-attach').disabled = blocked;
  $('#chat-attach').title = peer ? 'Dosya gönder (ya da dosyaları sohbete sürükleyin)' : 'Dosya bırak: kişi açılınca kendiliğinden gönderilir';
  $('#chat-emoji').disabled = !canSend;
  if (!canSend) closeEmoji();
  ta.placeholder = blocked ? 'Bu cihazı engellediniz' : peer ? 'Mesaj yazın…' : 'Mesaj bırakın · açılınca iletilir';
  $('#chat-send').disabled = !canSend || !ta.value.trim();
  $('#chat-shot').disabled = blocked;
  updateComposerNote();
}

function statusMeta(m) {
  // Grup mesajı: kaç kişiye ulaştı? Çevrimdışı olanlara geri gelince otomatik gider.
  if (m.recipients) {
    const waiting = m.pending?.length || 0;
    if (!waiting) return `<span title="Herkese iletildi">${ic.checks}</span>`;
    return `<span title="Çevrimdışı üyelere geri geldiklerinde otomatik iletilecek">${ic.clock}</span> ${m.recipients - waiting}/${m.recipients}`;
  }
  // Kapalı kişiye yazılan mesaj: kişi Nearby'ı açınca iletilir.
  if (m.pending?.length && m.status === 'sending') return `<span class="queued" title="Kişi çevrimdışı; Nearby'ı açınca kendiliğinden iletilecek">${ic.clock} açılınca iletilecek</span>`;
  if (m.status === 'sending') return `<span title="Gönderiliyor">${ic.clock}</span>`;
  if (m.status === 'sent') return `<span title="İletildi">${ic.checks}</span>`;
  if (m.status === 'failed') {
    return `· <span class="err" title="${esc(m.error || '')}">Gönderilemedi</span> · <button data-retry="${esc(m.id)}">Tekrar dene</button>`;
  }
  return '';
}

// ───────────────────────────── Sohbette resimler ─────────────────────────────
// Tek dosyalık resim balonları resmin kendisiyle gösterilir; tıklayınca resim gösterici açılır.
// Resim, mesaj kaydından arka uçta çözülen yoldan okunur (gönderende kaynak, alıcıda kaydedilen
// dosya). Büyük fotoğraflar küçük bir önizlemeye indirgenir; tam boyutu yalnızca gösterici yükler.

const IMG_EXT = /\.(png|jpe?g|jfif|gif|webp|bmp|avif|ico)$/i;
const IMG_MAX = 40 * 1024 * 1024; // arka uçtaki IMAGE_PREVIEW_MAX ile aynı
const THUMB_EDGE = 640; // önizlemenin uzun kenarı (px)
const THUMB_CACHE = 80;
const BUBBLE_W = 280; // balondaki resmin en büyük genişliği / yüksekliği
const BUBBLE_H = 300;
const thumbs = new Map(); // `${sohbet}|${mesaj}` → { url, w, h } | { failed } | {} (yükleniyor)
const thumbQueue = [];
let thumbBusy = 0;

const thumbKey = (chat, id) => `${chat}|${id}`;
const isNearBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 120;

function isImageMsg(m) {
  return !!m.file && m.file.count === 1 && m.file.total <= IMG_MAX && IMG_EXT.test(m.file.title || '');
}

// Resim hazır mı: gönderende hemen, alıcıda aktarım bitince.
function imageReady(m) {
  if (!isImageMsg(m)) return false;
  if (m.outgoing) return true;
  return (m.file.transfers || []).some((r) => state.transfers.get(r.id)?.status === 'done');
}

// Balonda resim gösteriliyor mu (yüklenemediyse normal dosya balonuna döner).
function imageShown(m) {
  return imageReady(m) && !thumbs.get(thumbKey(state.openChat, m.id))?.failed;
}

// Resmin balondaki boyutu: oran korunur, çok dar/uzun resimler makul sınırlarda kalır.
function bubbleImageSize(m) {
  const t = thumbs.get(thumbKey(state.openChat, m.id));
  if (!t?.w) return { w: 240, h: 170 };
  const scale = Math.min(1, BUBBLE_W / t.w, BUBBLE_H / t.h);
  return { w: Math.max(170, Math.round(t.w * scale)), h: Math.max(60, Math.round(t.h * scale)) };
}

function bubbleWidthStyle(m) {
  return `width:${bubbleImageSize(m).w + 12}px`;
}

function imagePart(m) {
  if (!imageShown(m)) return '';
  const t = thumbs.get(thumbKey(state.openChat, m.id));
  if (!t?.url) queueThumb(state.openChat, m.id);
  const { h } = bubbleImageSize(m);
  return `<button class="fb-img${t?.url ? '' : ' loading'}" data-view="${esc(m.id)}" style="height:${h}px" title="Büyüt">${
    t?.url ? `<img src="${t.url}" alt="${esc(m.file.title)}" draggable="false">` : ''}</button>`;
}

function sizeImageBubble(msgEl, m) {
  const bubble = msgEl.querySelector('.file-bubble');
  if (bubble) bubble.style.width = `${bubbleImageSize(m).w + 12}px`;
}

// Yüklenen (ya da yüklenemeyen) önizlemeyi açık sohbetteki balona yerleştirir; sohbet en
// alttaysa en altta kalır.
function updateImageBubble(chat, id) {
  if (!chatOpen() || state.openChat !== chat) return;
  const m = (state.history.get(chat) || []).find((x) => x.id === id);
  const msg = document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
  if (!m || !msg) return;
  const box = $('#messages');
  const stick = isNearBottom(box);
  const old = msg.querySelector('.fb-img');
  const html = imagePart(m);
  if (old) {
    if (html) old.outerHTML = html;
    else old.remove();
  }
  msg.classList.toggle('img-msg', !!html);
  if (html) sizeImageBubble(msg, m);
  else msg.querySelector('.file-bubble')?.style.removeProperty('width');
  const body = msg.querySelector('.fb-body');
  if (body) body.innerHTML = fileBubbleInner(m);
  if (stick) box.scrollTop = box.scrollHeight;
}

// Tauri ham baytları ArrayBuffer olarak döndürür.
async function fetchImageBlob(chat, id) {
  const data = await api.invoke('chat_image', { fingerprint: chat, id });
  const bytes = data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : new Uint8Array(data);
  return new Blob([bytes]);
}

function queueThumb(chat, id) {
  const k = thumbKey(chat, id);
  if (thumbs.has(k)) return;
  thumbs.set(k, {});
  thumbQueue.push([chat, id]);
  pumpThumbs();
}

function pumpThumbs() {
  while (thumbBusy < 3 && thumbQueue.length) {
    const [chat, id] = thumbQueue.shift();
    thumbBusy++;
    makeThumb(chat, id).finally(() => {
      thumbBusy--;
      pumpThumbs();
    });
  }
}

async function makeThumb(chat, id) {
  const k = thumbKey(chat, id);
  let entry;
  try {
    const blob = await fetchImageBlob(chat, id);
    const bmp = await createImageBitmap(blob);
    const { width: w, height: h } = bmp;
    const head = new TextDecoder().decode(await blob.slice(0, 3).arrayBuffer());
    let url;
    if (head === 'GIF' || (blob.size < 400 * 1024 && Math.max(w, h) <= THUMB_EDGE * 1.5)) {
      // Küçük resimler ve GIF'ler (hareket kaybolmasın) olduğu gibi gösterilir.
      url = URL.createObjectURL(blob);
    } else {
      const scale = Math.min(1, THUMB_EDGE / Math.max(w, h));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      const x = c.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(bmp, 0, 0, c.width, c.height);
      const small = await new Promise((res) => c.toBlob(res, 'image/webp', 0.85));
      url = URL.createObjectURL(small || blob);
    }
    bmp.close();
    entry = { url, w, h };
  } catch {
    entry = { failed: true };
  }
  thumbs.delete(k); // en sona taşı (en son kullanılan)
  thumbs.set(k, entry);
  // En eski küçük resimler atılır, ama açık sohbetinkiler asla: o sohbette sınırdan çok resim
  // varsa her yeni mesajda resimler baştan okunup birbirini atıyordu (ve ekrandakiler bozuluyordu).
  const openPrefix = `${state.openChat}|`;
  while (thumbs.size > THUMB_CACHE) {
    const victim = [...thumbs.keys()].find((key) => !key.startsWith(openPrefix));
    if (victim === undefined) break;
    const old = thumbs.get(victim);
    if (old.url) URL.revokeObjectURL(old.url);
    thumbs.delete(victim);
  }
  updateImageBubble(chat, id);
  if (viewer.open && viewer.chat === chat) renderViewerCount();
}

// ───────────────────────────── Resim gösterici ─────────────────────────────

const viewer = { open: false, chat: null, ids: [], index: 0, url: null, w: 0, h: 0, s: 1, x: 0, y: 0, fit: 1, token: 0, drag: null, dragged: false };

function viewerEl() {
  let el = $('#viewer');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'viewer';
  el.hidden = true;
  el.innerHTML = `
    <div class="vw-top">
      <div class="vw-info"><b id="vw-name"></b><span id="vw-sub"></span></div>
      <span id="vw-count"></span>
      <div class="vw-tools">
        <button class="vw-btn" data-vw="out" title="Uzaklaştır (−)"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M8 11h6"/></svg></button>
        <span id="vw-zoom">100%</span>
        <button class="vw-btn" data-vw="in" title="Yakınlaştır (+)"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4M8 11h6M11 8v6"/></svg></button>
        <button class="vw-btn" data-vw="fit" title="Ekrana sığdır (0)"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>
        <span class="vw-sep"></span>
        <button class="vw-btn" data-vw="open" title="Varsayılan uygulamada aç"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg></button>
        <button class="vw-btn" data-vw="reveal" title="Klasörde göster">${ic.reveal}</button>
        <button class="vw-btn" data-vw="close" title="Kapat (Esc)">${ic.x}</button>
      </div>
    </div>
    <div class="vw-stage"><img id="vw-img" alt="" draggable="false"><div class="vw-msg" id="vw-msg"></div></div>
    <button class="vw-nav prev" data-vw="prev" title="Önceki (←)"><svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
    <button class="vw-nav next" data-vw="next" title="Sonraki (→)"><svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg></button>`;
  document.body.appendChild(el);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-vw]');
    if (b) return viewerAction(b.dataset.vw);
    // Resmin dışındaki boş alana tıklamak kapatır.
    if (e.target.classList.contains('vw-stage') && !viewer.dragged) closeViewer();
  });
  const stage = el.querySelector('.vw-stage');
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomViewer(viewer.s * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  stage.addEventListener('dblclick', (e) => {
    const r = stage.getBoundingClientRect();
    const zoomed = viewer.s > viewer.fit * 1.01;
    zoomViewer(zoomed ? viewer.fit : Math.max(1, viewer.fit * 2), e.clientX - r.left, e.clientY - r.top);
  });
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.target.closest('#vw-img')) return;
    viewer.drag = { x: e.clientX, y: e.clientY, ox: viewer.x, oy: viewer.y };
    viewer.dragged = false;
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!viewer.drag) return;
    const dx = e.clientX - viewer.drag.x;
    const dy = e.clientY - viewer.drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) viewer.dragged = true;
    viewer.x = viewer.drag.ox + dx;
    viewer.y = viewer.drag.oy + dy;
    applyViewer();
  });
  const endDragView = () => {
    viewer.drag = null;
    setTimeout(() => { viewer.dragged = false; }, 0);
  };
  stage.addEventListener('pointerup', endDragView);
  stage.addEventListener('pointercancel', endDragView);
  window.addEventListener('resize', () => viewer.open && fitViewer());
  return el;
}

// Sohbetteki gösterilebilir resimler (sırayla).
function viewerIds(chat) {
  return (state.history.get(chat) || []).filter((m) => imageShown(m)).map((m) => m.id);
}

function openViewer(id) {
  if (lockVisible() || !state.openChat) return;
  closeEmoji();
  viewer.chat = state.openChat;
  viewer.ids = viewerIds(viewer.chat);
  viewer.index = Math.max(0, viewer.ids.indexOf(id));
  viewer.open = true;
  viewerEl().hidden = false;
  showViewerImage();
}

function closeViewer() {
  if (!viewer.open) return;
  viewer.open = false;
  viewer.token++;
  $('#viewer').hidden = true;
  $('#vw-img').removeAttribute('src');
  if (viewer.url) URL.revokeObjectURL(viewer.url);
  viewer.url = null;
}

function renderViewerCount() {
  const current = viewer.ids[viewer.index];
  viewer.ids = viewerIds(viewer.chat);
  viewer.index = Math.max(0, viewer.ids.indexOf(current));
  const n = viewer.ids.length;
  $('#vw-count').textContent = n > 1 ? `${viewer.index + 1} / ${n}` : '';
  $('#viewer .vw-nav.prev').hidden = viewer.index <= 0;
  $('#viewer .vw-nav.next').hidden = viewer.index >= n - 1;
}

async function showViewerImage() {
  const id = viewer.ids[viewer.index];
  const m = (state.history.get(viewer.chat) || []).find((x) => x.id === id);
  if (!m) return closeViewer();
  const token = ++viewer.token;
  const img = $('#vw-img');
  $('#vw-msg').textContent = '';
  $('#vw-name').textContent = m.file.title;
  const who = m.outgoing ? 'Siz' : (m.senderName || state.chats.get(viewer.chat)?.name || '');
  $('#vw-sub').textContent = `${who} · ${dayLabel(m.at)} ${fmtTime(m.at)} · ${fmtBytes(m.file.total)}`;
  renderViewerCount();
  if (viewer.url) URL.revokeObjectURL(viewer.url);
  viewer.url = null;
  // Önce eldeki önizleme gösterilir, tam boyut gelince değiştirilir.
  const t = thumbs.get(thumbKey(viewer.chat, id));
  if (t?.url) {
    viewer.w = t.w;
    viewer.h = t.h;
    img.src = t.url;
    img.hidden = false;
    fitViewer();
  } else {
    img.hidden = true;
  }
  try {
    const blob = await fetchImageBlob(viewer.chat, id);
    if (token !== viewer.token) return;
    const url = URL.createObjectURL(blob);
    const probe = new Image();
    probe.src = url;
    await probe.decode();
    if (token !== viewer.token) return URL.revokeObjectURL(url);
    viewer.url = url;
    const sameSize = !img.hidden && viewer.w === probe.naturalWidth && viewer.h === probe.naturalHeight;
    viewer.w = probe.naturalWidth;
    viewer.h = probe.naturalHeight;
    img.src = url;
    img.hidden = false;
    if (!sameSize) fitViewer();
  } catch (e) {
    if (token !== viewer.token) return;
    if (!t?.url) $('#vw-msg').textContent = `Resim açılamadı${typeof e === 'string' ? `: ${e}` : ''}`;
  }
}

function fitViewer() {
  const stage = $('#viewer .vw-stage');
  if (!viewer.w || !stage) return;
  viewer.fit = Math.min(1, (stage.clientWidth - 48) / viewer.w, (stage.clientHeight - 32) / viewer.h);
  viewer.s = viewer.fit;
  applyViewer();
}

function zoomViewer(s, cx, cy) {
  if (!viewer.w) return;
  const stage = $('#viewer .vw-stage');
  if (cx == null) {
    cx = stage.clientWidth / 2;
    cy = stage.clientHeight / 2;
  }
  const next = Math.min(Math.max(s, viewer.fit), Math.max(8, viewer.fit));
  viewer.x = cx - ((cx - viewer.x) * next) / viewer.s;
  viewer.y = cy - ((cy - viewer.y) * next) / viewer.s;
  viewer.s = next;
  applyViewer();
}

// Ölçek/konumu uygular: resim alandan küçükse ortalanır, büyükse kenar dışına kaydırılamaz.
function applyViewer() {
  const stage = $('#viewer .vw-stage');
  const W = stage.clientWidth;
  const H = stage.clientHeight;
  const w = viewer.w * viewer.s;
  const h = viewer.h * viewer.s;
  viewer.x = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, viewer.x));
  viewer.y = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, viewer.y));
  const img = $('#vw-img');
  img.style.width = `${viewer.w}px`;
  img.style.height = `${viewer.h}px`;
  img.style.transform = `translate(${viewer.x}px, ${viewer.y}px) scale(${viewer.s})`;
  img.classList.toggle('grab', viewer.s > viewer.fit * 1.01);
  $('#vw-zoom').textContent = `${Math.round(viewer.s * 100)}%`;
}

function stepViewer(d) {
  const i = viewer.index + d;
  if (i < 0 || i >= viewer.ids.length) return;
  viewer.index = i;
  showViewerImage();
}

function viewerAction(a) {
  const id = viewer.ids[viewer.index];
  if (a === 'close') closeViewer();
  else if (a === 'prev') stepViewer(-1);
  else if (a === 'next') stepViewer(1);
  else if (a === 'in') zoomViewer(viewer.s * 1.25);
  else if (a === 'out') zoomViewer(viewer.s / 1.25);
  else if (a === 'fit') fitViewer();
  else if ((a === 'open' || a === 'reveal') && id) {
    api.invoke('chat_image_open', { fingerprint: viewer.chat, id, reveal: a === 'reveal' })
      .catch((e) => toast(String(e), { type: 'error' }));
  }
}

window.addEventListener('keydown', (e) => {
  if (!viewer.open || modalKind || lockVisible()) return;
  const map = { Escape: 'close', ArrowLeft: 'prev', ArrowRight: 'next', '+': 'in', '=': 'in', '-': 'out', '0': 'fit' };
  const a = map[e.key];
  if (!a) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  viewerAction(a);
}, true);

// Dosya balonu: durum ve ilerleme bağlı aktarım kayıtlarından (state.transfers) okunur.
function fileBubbleInner(m) {
  const f = m.file;
  const ts = (f.transfers || []).map((r) => state.transfers.get(r.id)).filter(Boolean);
  const icon = f.count > 1 ? ic.folder : ic.file;
  const showsImage = imageShown(m);
  let status = '';
  let bar = '';
  let actions = '';
  if (m.recipients) {
    // Grup gönderimi: kaç kişiye ulaştı?
    const done = ts.filter((t) => t.status === 'done').length;
    const active = ts.filter((t) => t.status === 'active' || t.status === 'waiting').length;
    const waiting = m.pending?.length || 0;
    const parts = [`${done}/${m.recipients} kişi aldı`];
    if (active) parts.push(`${active} gönderiliyor`);
    if (waiting) parts.push(`${waiting} kişi çevrimdışı · gelince gönderilecek`);
    status = m.error ? `<span class="err">${esc(m.error)}</span>` : esc(parts.join(' · '));
  } else if (ts.length) {
    const t = ts[0];
    const pct = t.total > 0 ? Math.floor((t.done / t.total) * 100) : 100;
    const label = {
      waiting: t.error || (t.direction === 'send' ? 'Onay bekleniyor…' : 'Hazırlanıyor…'),
      active: `%${pct}${t.speed > 0 ? ` · ${fmtSpeed(t.speed)}` : ''}`,
      done: t.direction === 'send' ? 'Gönderildi' : 'Alındı',
      declined: t.error || 'Reddedildi',
      cancelled: t.error || 'İptal edildi',
      paused: 'Duraklatıldı',
      failed: t.error || 'Başarısız oldu',
    }[t.status] || '';
    status = `<span class="fb-st ${esc(t.status)}">${esc(label)}</span>`;
    if (t.status === 'active' || t.status === 'paused') bar = `<div class="fb-bar"><i style="width:${pct}%"></i></div>`;
    if (t.status === 'active' || t.status === 'waiting') {
      actions = `<button class="icon-btn sm" data-fact="cancel" data-tid="${esc(t.id)}" title="İptal et">${ic.x}</button>`;
    } else if (t.status === 'done' && t.direction === 'receive' && t.savePath) {
      actions = `<button class="icon-btn sm" data-fact="reveal" data-tid="${esc(t.id)}" title="Klasörde göster">${ic.reveal}</button>`;
    } else if (t.direction === 'send' && t.sources?.length && ['failed', 'paused', 'declined', 'cancelled'].includes(t.status)) {
      actions = t.status === 'paused'
        ? `<button class="icon-btn sm" data-fact="retry" data-tid="${esc(t.id)}" title="Devam ettir">${ic.play}</button>`
        : `<button class="icon-btn sm" data-fact="retry" data-tid="${esc(t.id)}" title="Tekrar dene">${ic.retry}</button>`;
    }
  }
  return `
    <div class="fb-row">
      ${showsImage ? '' : `<span class="fb-icon">${icon}</span>`}
      <div class="fb-main">
        <div class="fb-title" title="${esc(f.title)}">${esc(f.title)}</div>
        <div class="fb-sub">${f.count} dosya · ${fmtBytes(f.total)}</div>
      </div>
      ${actions}
    </div>
    ${bar}
    ${status ? `<div class="fb-status">${status}</div>` : ''}`;
}

// Açık sohbetteki, bu aktarıma bağlı dosya balonlarını yeniler.
function refreshFileBubbles(tid) {
  if (!chatOpen()) return;
  for (const m of state.history.get(state.openChat) || []) {
    if (!m.file?.transfers?.some((r) => r.id === tid)) continue;
    const msg = document.querySelector(`.msg[data-id="${CSS.escape(m.id)}"]`);
    const body = msg?.querySelector('.fb-body');
    if (!body) continue;
    // Alınan resim tamamlandıysa önizleme şimdi eklenir.
    if (!msg.querySelector('.fb-img') && imageShown(m)) {
      const stick = isNearBottom($('#messages'));
      body.insertAdjacentHTML('beforebegin', imagePart(m));
      msg.classList.add('img-msg');
      sizeImageBubble(msg, m);
      if (stick) $('#messages').scrollTop = $('#messages').scrollHeight;
    }
    body.innerHTML = fileBubbleInner(m);
  }
}

function renderMessages(forceBottom = false) {
  const box = $('#messages');
  const hitRe = searchRegex();
  const list = state.history.get(state.openChat) || [];
  renderPinBar(list);
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (!list.length) {
    box.innerHTML = `<div class="empty small-empty"><h3>Henüz mesaj yok</h3>
      <p>Mesajlar şifreli olarak doğrudan karşı bilgisayara gider, hiçbir sunucuya uğramaz.</p></div>`;
    return;
  }
  let html = '';
  let lastDay = '';
  let prev = null; // önceki balonun yönü + göndereni (grupta isim tekrarını önlemek için)
  for (const m of list) {
    const day = new Date(m.at).toDateString();
    if (day !== lastDay) {
      html += `<div class="day-sep">${esc(dayLabel(m.at))}</div>`;
      lastDay = day;
      prev = null;
    }
    if (m.system) {
      html += `<div class="sys-msg">${esc(m.text)}</div>`;
      prev = null;
      continue;
    }
    const dir = m.outgoing ? 'out' : 'in';
    const who = `${dir}:${m.sender || ''}`;
    const first = prev !== who;
    const sender = !m.outgoing && m.senderName && first
      ? `<div class="sender" style="color:hsl(${hue(m.sender)} 65% 55%)">${esc(m.senderName)}</div>`
      : '';
    if (m.file) {
      const img = imagePart(m);
      html += `
      <div class="msg ${dir}${first ? ' first' : ''} file-msg${img ? ' img-msg' : ''}" data-id="${esc(m.id)}">
        ${sender}
        <div class="bubble file-bubble" style="${img ? bubbleWidthStyle(m) : ''}">${img}<div class="fb-body">${fileBubbleInner(m)}</div></div>
        <div class="meta">${esc(fmtTime(m.at))}</div>
      </div>`;
      prev = who;
      continue;
    }
    html += textMessageHtml(m, dir, first, sender, hitRe);
    prev = who;
  }
  box.innerHTML = html;
  if (hitRe) {
    const hits = updateSearchHits();
    hits.forEach((h, i) => h.classList.toggle('hit-cur', i === chatx.hit));
    return;
  }
  if (forceBottom || nearBottom) box.scrollTop = box.scrollHeight;
}
$('#messages').addEventListener('keydown', (e) => {
  const link = e.key === 'Enter' && e.target.closest?.('.msg-link');
  if (link) call('open_url', { url: link.dataset.url }).catch(() => {});
});
$('#messages').addEventListener('click', async (e) => {
  const link = e.target.closest('.msg-link');
  if (link) {
    e.preventDefault();
    call('open_url', { url: link.dataset.url }).catch(() => {});
    return;
  }
  const v = e.target.closest('[data-view]');
  if (v) return openViewer(v.dataset.view);
  const fb = e.target.closest('[data-fact]');
  if (fb) {
    const t = state.transfers.get(fb.dataset.tid);
    if (fb.dataset.fact === 'cancel') call('cancel_transfer', { id: fb.dataset.tid }).catch(() => {});
    if (fb.dataset.fact === 'retry') call('retry_transfer', { id: fb.dataset.tid }).catch(() => {});
    if (fb.dataset.fact === 'reveal' && t?.savePath) call('reveal_path', { path: t.savePath }).catch(() => {});
    return;
  }
  const b = e.target.closest('[data-retry]');
  if (b && state.openChat) call('chat_retry', { fingerprint: state.openChat, id: b.dataset.retry }).catch(() => {});
  if (e.target.closest('[data-copy]')) {
    const id = e.target.closest('.msg')?.dataset.id;
    const m = (state.history.get(state.openChat) || []).find((x) => x.id === id);
    if (!m) return;
    try {
      await navigator.clipboard.writeText(m.text);
      toast('Mesaj panoya kopyalandı', { type: 'success', timeout: 2000 });
    } catch {
      toast('Panoya kopyalanamadı', { type: 'error' });
    }
  }
});

function autoGrow() {
  const ta = $('#composer');
  ta.style.height = 'auto';
  // Boş textarea'nın scrollHeight'i placeholder sarınca şişebilir (2 satır görünür); boşken
  // ölçme, CSS min-height ile tek satırda ve düğmelerle hizalı kalsın.
  if (ta.value) ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  // Kaydırma çubuğu yalnızca yazı sığmayınca görünsün.
  ta.style.overflowY = ta.scrollHeight > 140 ? 'auto' : 'hidden';
}

function updateComposerNote() {
  const n = $('#composer').value.length;
  const note = $('#composer-note');
  note.classList.toggle('warn', n > 3800);
  note.textContent = n > 3500 ? `${n} / 4000 karakter` : $('#composer').disabled ? '' : 'Enter: gönder · Shift+Enter: yeni satır';
}

async function sendChat() {
  closeEmoji();
  const ta = $('#composer');
  const text = ta.value.trim();
  const key = state.openChat;
  if (!text || (ta.disabled && !chatx.edit) || !key) return;
  const peer = peerByFp(key);
  if (!groupOf(key) && !FP_RE.test(key) && !chatx.edit) return;
  try {
    if (chatx.edit) {
      await call('chat_edit', { key, id: chatx.edit.id, text });
      chatx.edit = null;
      renderReplyBar();
      ta.value = '';
      autoGrow();
      updateComposerNote();
      renderChatHead();
      return;
    }
    const replyTo = chatx.reply?.id || null;
    if (groupOf(key)) await call('group_send', { key, text, replyTo });
    else if (peer) await call('chat_send', { peerId: peer.id, text, replyTo });
    else {
      await call('chat_send_to', { fingerprint: key, name: personName(key), text, replyTo });
      offlineNotice(key, 'Mesajınız');
    }
    chatx.reply = null;
    renderReplyBar();
    $('#mention-pop').hidden = true;
    ta.value = '';
    autoGrow();
    updateComposerNote();
    $('#chat-send').disabled = true;
  } catch { /* toast gösterildi */ }
}

let lastTypingSent = 0;
$('#composer').addEventListener('input', () => {
  // Karşı tarafa "yazıyor…" sinyali (en fazla 2,5 sn'de bir).
  if (state.openChat && $('#composer').value.trim() && Date.now() - lastTypingSent > 2500) {
    lastTypingSent = Date.now();
    api.invoke('send_typing', { key: state.openChat }).catch(() => {});
  }
  autoGrow();
  updateComposerNote();
  $('#chat-send').disabled = $('#composer').disabled || !$('#composer').value.trim();
});
$('#composer').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChat();
  }
});
$('#chat-send').onclick = sendChat;
// Açık sohbete dosya/klasör gönderir: birebir sohbette o kişiye, grupta tüm üyelere
// (çevrimdışı üyelere geri geldiklerinde).
async function sendToChat(paths, target = state.openChat) {
  const key = target;
  if (!key || !paths?.length) return;
  if (groupOf(key)) {
    try {
      await call('group_send_files', { key, paths });
    } catch { /* toast gösterildi */ }
    return;
  }
  const peer = peerByFp(key);
  if (!peer) return queueFiles(key, paths);
  sendPaths(peer, paths);
}

// ───────── Emoji ─────────
const EMOJI_SETS = [
  ['Yüzler', '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤗 🤔 🤨 😐 😑 😶 🙄 😏 😬 😌 😔 😴 😷 🤒 🤯 🥳 😎 🤓 😕 🙁 😮 😲 😳 🥺 😢 😭 😱 😤 😡'],
  ['Eller', '👍 👎 👌 ✌️ 🤞 🤝 🙏 👏 🙌 👋 💪 ✍️ 👀 🫡 🤷 🙋'],
  ['Kalpler ve semboller', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💯 ✅ ❌ ⚠️ ❗ ❓ ⭐ ✨ 🔥 💡 🎉 🎊 🚀 ⏰ 📌 🔒'],
  ['İş', '📁 📂 📄 📎 📊 📈 📉 🗂️ 🗓️ 📅 ✉️ 📧 💻 🖥️ 🖨️ ⌨️ 📱 ☎️ 💾 🔗 🧾 💼 ☕ 🍕'],
];
function recentEmoji() {
  try { return JSON.parse(localStorage.getItem('ff-emoji') || '[]'); } catch { return []; }
}
function rememberEmoji(e) {
  try { localStorage.setItem('ff-emoji', JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 16))); } catch { /* yok say */ }
}
function renderEmoji() {
  const recent = recentEmoji();
  const sets = recent.length ? [['Son kullanılanlar', recent.join(' ')], ...EMOJI_SETS] : EMOJI_SETS;
  $('#emoji-pop').innerHTML = sets.map(([title, list]) => `
    <h4>${esc(title)}</h4>
    <div class="emoji-grid">${list.split(' ').filter(Boolean).map((e) => `<button data-emoji="${esc(e)}">${e}</button>`).join('')}</div>`).join('');
}
const emojiOpen = () => !$('#emoji-pop').hidden;
function closeEmoji() { $('#emoji-pop').hidden = true; }
$('#chat-emoji').onclick = (e) => {
  e.stopPropagation();
  if ($('#composer').disabled) return;
  if (emojiOpen()) return closeEmoji();
  renderEmoji();
  $('#emoji-pop').hidden = false;
};
$('#emoji-pop').addEventListener('click', (e) => {
  e.stopPropagation();
  const b = e.target.closest('[data-emoji]');
  if (!b) return;
  const ta = $('#composer');
  if (ta.disabled) return closeEmoji();
  ta.setRangeText(b.dataset.emoji, ta.selectionStart, ta.selectionEnd, 'end');
  ta.dispatchEvent(new Event('input'));
  ta.focus();
  rememberEmoji(b.dataset.emoji);
});
document.addEventListener('click', (e) => { if (emojiOpen() && !e.target.closest('#emoji-pop')) closeEmoji(); });
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && emojiOpen()) { closeEmoji(); e.stopImmediatePropagation(); }
}, true);

$('#chat-attach').onclick = async () => {
  if ($('#composer').disabled) return;
  const key = state.openChat; // seçim penceresi açıkken sohbet değişirse yanlış kişiye gitmesin
  const sel = await api.pick({ multiple: true, directory: false, title: 'Sohbete gönderilecek dosyalar' });
  if (sel) sendToChat(Array.isArray(sel) ? sel : [sel], key);
};

// Sohbette ekran görüntüsü veya Gezgin'den kopyalanan dosya yapıştırılırsa dosya olarak gönderilir.
$('#composer').addEventListener('paste', (e) => {
  const types = [...(e.clipboardData?.types || [])];
  if (!types.includes('Files') || types.includes('text/plain')) return;
  const key = state.openChat;
  const peer = key && !groupOf(key) ? peerByFp(key) : null;
  e.preventDefault();
  if (!peer) return toast('Gruba yapıştırarak gönderilemiyor; ataç düğmesini ya da sürükle-bırakı kullanın', { type: 'error' });
  sendClipboard([peer.id]);
});

function confirmDialog(title, text, okLabel, danger = false) {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v) => { answered = true; closeModal(); resolve(v); };
    const m = openModal('confirm', `
      <h3>${esc(title)}</h3>
      <p class="lead">${esc(text)}</p>
      <div class="foot">
        <button class="btn ghost" data-no>Vazgeç</button>
        <button class="btn ${danger ? 'danger' : ''}" data-yes autofocus>${esc(okLabel)}</button>
      </div>`, { onClose: () => { if (!answered) resolve(false); } });
    m.querySelector('[data-no]').onclick = () => done(false);
    m.querySelector('[data-yes]').onclick = () => done(true);
  });
}

$('#chat-block').onclick = async () => {
  const fp = state.openChat;
  if (!fp) return;
  const name = peerByFp(fp)?.name || state.chats.get(fp)?.name || 'Bu cihaz';
  const blocked = isBlocked(fp);
  if (!blocked && !(await confirmDialog(`${name} engellensin mi?`,
    'Bu cihazdan gelen mesajlar ve dosyalar otomatik olarak reddedilir. Engeli istediğiniz zaman kaldırabilirsiniz.', 'Engelle', true))) return;
  state.settings = await call('set_blocked', { fingerprint: fp, name, blocked: !blocked });
  renderChatHead();
  toast(blocked ? `${name} için engel kaldırıldı` : `${name} engellendi`, { type: 'success' });
};

$('#chat-clear').onclick = async () => {
  const fp = state.openChat;
  if (!fp) return;
  if (!(await confirmDialog('Sohbet geçmişi silinsin mi?',
    'Yalnızca bu bilgisayardaki kopya silinir; karşı taraftaki mesajlar etkilenmez.', 'Sil', true))) return;
  await call('chat_clear', { fingerprint: fp });
  const conv = state.chats.get(fp);
  if (conv?.group && !conv.left) {
    // Etkin grupta yalnızca mesajlar silinir, grup kalır.
    state.history.set(fp, (state.history.get(fp) || []).filter((m) => m.outgoing && m.pending?.length));
    conv.last = null;
    conv.unread = 0;
    renderMessages(true);
    renderConvs();
    return;
  }
  state.history.delete(fp);
  state.chats.delete(fp);
  closeChat();
  renderPeers();
};

// ───────────────────────────── Gruplar ─────────────────────────────

/// Gruba eklenebilecek kişiler: çevrimiçi cihazlar + daha önce yazışılan (çevrimdışı) kişiler.
function candidatePeople(exclude = new Set()) {
  const map = new Map();
  state.peers.filter((p) => !p.blocked).forEach((p) => map.set(p.fingerprint, { fingerprint: p.fingerprint, name: p.name, online: true }));
  state.chats.forEach((c) => {
    if (!c.group && !map.has(c.fingerprint) && !isBlocked(c.fingerprint)) {
      map.set(c.fingerprint, { fingerprint: c.fingerprint, name: c.name, online: false });
    }
  });
  Object.entries(people.known).forEach(([fp, k]) => {
    if (!map.has(fp) && !isBlocked(fp) && fp !== myFp()) map.set(fp, { fingerprint: fp, name: k.name, online: false });
  });
  return [...map.values()]
    .filter((p) => !exclude.has(p.fingerprint))
    .sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name, LOCALE));
}

function personRow(p, checked) {
  return `
    <label class="recip ${checked ? 'on' : ''}" data-fp="${esc(p.fingerprint)}">
      <input type="checkbox" ${checked ? 'checked' : ''} />
      <span class="avatar" style="background:${grad(p.fingerprint)}">${face(p.fingerprint, p.name)}</span>
      <span class="r-name">${esc(p.name)}</span>
      ${p.online ? '<span class="online-dot" title="Çevrimiçi"></span>' : '<span class="off">çevrimdışı</span>'}
    </label>`;
}

function showGroupCreate() {
  const selected = new Set();
  const m = openModal('group-new', `
    <h3>Yeni grup</h3>
    <p class="lead">Grup mesajları her üyeye şifreli olarak ayrı ayrı gider. Çevrimdışı üyeler, geri geldiklerinde mesajları otomatik alır.</p>
    <div class="field">
      <label for="g-name">Grup adı</label>
      <input class="input" id="g-name" maxlength="40" placeholder="ör. Proje Ekibi" autofocus />
    </div>
    <div class="field">
      <label>Üyeler</label>
      <div class="recips" id="g-people"></div>
      <div class="err" id="g-err"></div>
    </div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="g-create" disabled>Grubu oluştur</button>
    </div>`);
  const people = candidatePeople();
  const render = () => {
    m.querySelector('#g-people').innerHTML = people.length
      ? people.map((p) => personRow(p, selected.has(p.fingerprint))).join('')
      : '<span class="muted small">Eklenecek kimse yok. Ağda başka bir Nearby görünmeli.</span>';
    const name = m.querySelector('#g-name').value.trim();
    const btn = m.querySelector('#g-create');
    btn.disabled = !name || !selected.size;
    btn.textContent = selected.size ? `Grubu oluştur (${selected.size + 1} kişi)` : 'Grubu oluştur';
  };
  m.querySelector('#g-people').addEventListener('change', (e) => {
    const fp = e.target.closest('.recip')?.dataset.fp;
    if (!fp) return;
    e.target.checked ? selected.add(fp) : selected.delete(fp);
    render();
  });
  m.querySelector('#g-name').addEventListener('input', render);
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#g-create').onclick = async () => {
    try {
      const summary = await api.invoke('group_create', { name: m.querySelector('#g-name').value, members: [...selected] });
      state.chats.set(summary.fingerprint, summary);
      closeModal();
      setTab('chats');
      renderConvs();
      openChat(summary.fingerprint);
    } catch (e) {
      m.querySelector('#g-err').textContent = String(e);
    }
  };
  render();
}
$('#btn-new-group').onclick = showGroupCreate;

function showGroupMembers() {
  const key = state.openChat;
  const conv = state.chats.get(key);
  const g = conv?.group;
  if (!g) return;
  const isAdmin = g.admin === myFp() && !conv.left && !g.deleted;
  const removing = new Set();
  const adding = new Set();
  const m = openModal('group-members', `
    <h3>${esc(conv.name)}</h3>
    <p class="lead">${isAdmin ? 'Grubun yöneticisi sizsiniz: adı değiştirebilir, üye ekleyip çıkarabilirsiniz.' : 'Grubu yalnızca oluşturan kişi düzenleyebilir.'}</p>
    ${isAdmin ? `<div class="field"><label for="gm-name">Grup adı</label><input class="input" id="gm-name" maxlength="40" value="${esc(conv.name)}" /></div>` : ''}
    <div class="field">
      <label>Üyeler (${g.members.length})</label>
      <div class="member-list" id="gm-list"></div>
    </div>
    ${isAdmin ? '<div class="field"><label>Üye ekle</label><div class="recips" id="gm-add"></div></div>' : ''}
    <div class="err" id="gm-err"></div>
    <div class="foot">
      <button class="btn ghost" data-close>${isAdmin ? 'Vazgeç' : 'Kapat'}</button>
      ${isAdmin ? '<button class="btn" id="gm-save">Kaydet</button>' : ''}
    </div>`);
  const render = () => {
    m.querySelector('#gm-list').innerHTML = g.members.map((mem) => {
      const me = mem.fingerprint === myFp();
      const online = me || !!peerByFp(mem.fingerprint);
      return `
        <div class="member ${removing.has(mem.fingerprint) ? 'removing' : ''}">
          <span class="avatar" style="background:${grad(mem.fingerprint)}">${face(mem.fingerprint, mem.name)}</span>
          <span class="m-name">${esc(mem.name)}${me ? ' <span class="muted small">(siz)</span>' : ''}
            ${mem.fingerprint === g.admin ? '<span class="badge admin">Yönetici</span>' : ''}</span>
          ${online ? '<span class="online-dot" title="Çevrimiçi"></span>' : '<span class="muted small">çevrimdışı</span>'}
          ${isAdmin && !me ? `<button class="icon-btn sm" data-rm="${esc(mem.fingerprint)}" title="${removing.has(mem.fingerprint) ? 'Geri al' : 'Gruptan çıkar'}">${ic.x}</button>` : ''}
        </div>`;
    }).join('');
    if (isAdmin) {
      const people = candidatePeople(new Set(g.members.map((x) => x.fingerprint)));
      m.querySelector('#gm-add').innerHTML = people.length
        ? people.map((p) => personRow(p, adding.has(p.fingerprint))).join('')
        : '<span class="muted small">Eklenebilecek başka kimse yok.</span>';
    }
  };
  m.querySelector('#gm-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    removing.has(b.dataset.rm) ? removing.delete(b.dataset.rm) : removing.add(b.dataset.rm);
    render();
  });
  m.querySelector('#gm-add')?.addEventListener('change', (e) => {
    const fp = e.target.closest('.recip')?.dataset.fp;
    if (!fp) return;
    e.target.checked ? adding.add(fp) : adding.delete(fp);
    render();
  });
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#gm-save')?.addEventListener('click', async () => {
    try {
      const summary = await api.invoke('group_edit', {
        key, name: m.querySelector('#gm-name').value, add: [...adding], remove: [...removing],
      });
      state.chats.set(key, { ...state.chats.get(key), ...summary });
      closeModal();
      renderChatHead();
      renderConvs();
    } catch (e) {
      m.querySelector('#gm-err').textContent = String(e);
    }
  });
  render();
}
$('#chat-members').onclick = showGroupMembers;

$('#chat-leave').onclick = async () => {
  const key = state.openChat;
  const conv = state.chats.get(key);
  const g = conv?.group;
  if (!g) return;
  const admin = g.admin === myFp();
  const ok = await confirmDialog(
    admin ? `“${conv.name}” herkes için silinsin mi?` : `“${conv.name}” grubundan ayrılınsın mı?`,
    admin
      ? 'Grubu siz oluşturdunuz. Silerseniz grup tüm üyeler için kapanır; mesaj geçmişi herkesin bilgisayarında kalır.'
      : 'Artık bu gruptan mesaj almazsınız. Geçmiş bu bilgisayarda kalır.',
    admin ? 'Grubu sil' : 'Ayrıl', true);
  if (!ok) return;
  await call('group_leave', { key });
};

function onConversation(summary) {
  const prev = state.chats.get(summary.fingerprint) || {};
  state.chats.set(summary.fingerprint, { ...prev, ...summary });
  renderConvs();
  if (state.openChat === summary.fingerprint) renderChatHead();
}

// ───────────────────────────── Bildirime tıklama ─────────────────────────────

function onNotificationClick(target = {}) {
  // Kilitliyken hiçbir ekran açılmaz; kilit açılınca kullanıcı kendisi bakar.
  if (lockVisible()) return;
  if (target.view === 'phone') return openPhone();
  if (target.view === 'feedback') return openFeedback();
  if (target.view === 'screen' && target.session) return watchScreen(target.session);
  if (modalKind && modalKind !== 'incoming') closeModal();
  if (officeOpen()) closeOffice();
  if (target.view === 'chat' && target.key) {
    openChat(target.key);
  } else if (target.view === 'polls') {
    if (chatOpen()) closeChat();
    if (shareOpen()) closeShare();
    if (target.id && state.polls.some((p) => p.id === target.id)) openPoll(target.id);
    else setTab('polls');
  } else if (target.view === 'transfers') {
    if (chatOpen()) closeChat();
    setTab('transfers');
    const el = target.transferId && document.getElementById(`t-${target.transferId}`);
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
  }
}

const seenMsgs = new Set();
function onChat({ fingerprint: fp, name, unread, incoming, message }) {
  // Mesaj geldi: o kişinin "yazıyor…" göstergesi kalkar.
  if (incoming && state.typing?.get(fp) && (!message.sender || state.typing.get(fp).fp === message.sender)) state.typing.delete(fp);
  const c = state.chats.get(fp) || { fingerprint: fp, name, unread: 0, last: null };
  c.name = name;
  c.unread = unread;
  if (!c.last || c.last.id === message.id || message.at >= c.last.at) c.last = message;
  state.chats.set(fp, c);
  const hist = state.history.get(fp);
  let isNew = true;
  if (hist) {
    const i = hist.findIndex((m) => m.id === message.id);
    isNew = i < 0;
    if (i >= 0) hist[i] = message; else hist.push(message);
  }
  // Favoriler için etkileşim puanı: her yeni mesaj/dosya bir kez sayılır (durum güncellemeleri değil).
  if (!message.system && !seenMsgs.has(message.id)) {
    seenMsgs.add(message.id);
    const who = groupOf(fp) ? (incoming ? message.sender : null) : fp;
    if (who) bumpInteract(who, message.file ? 2 : 1);
  }
  const viewing = state.openChat === fp && chatOpen();
  if (viewing) {
    renderMessages(!incoming && isNew);
    renderChatHead();
    if (incoming && document.hasFocus()) markRead(fp);
  } else if (incoming) {
    const who = message.senderName ? `${name} · ${message.senderName}` : name;
    toast(`${who}: ${message.text.replace(/\s+/g, ' ').slice(0, 80)}`, {
      action: 'Aç', timeout: 6000, onAction: () => openChat(fp, name),
    });
  }
  renderConvs();
  schedulePeers();
  officeOnChat(fp, incoming, message);
}

// ───────────────────────────── Güncelleme ─────────────────────────────

/** "1.10.0" > "1.9.2"? Geçersiz sürümler asla yeni sayılmaz (update.rs: is_newer). */
function isNewerVersion(a, b) {
  const p = (v) => (/^\d+\.\d+\.\d+$/.test(v || '') ? v.split('.').map(Number) : null);
  const x = p(a), y = p(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Kişi kartında "Güncellemeyi gönder": karşı taraf bilinen en yeni sürümden eskiyse ve sistemi
 *  için paket yayınlanıyorsa (eski Windows sürümleri `plat` duyurmaz). */
function canSendUpdate(p) {
  if (!p || isBlocked(p.fingerprint) || !state.update?.latest) return false;
  if (!p.plat && p.os !== 'windows') return false;
  return isNewerVersion(state.update.latest, p.version);
}

function updateServingText() {
  const list = state.update?.serving || [];
  if (!list.length) return '';
  const names = { 'windows-x64': 'Windows', 'macos-universal': 'macOS', 'linux-x64-appimage': 'Linux AppImage', 'linux-x64-deb': 'Linux .deb' };
  return `Bu cihaz ağa şu paketleri dağıtıyor: ${list.map((e) => { const [pl, v] = e.split('@'); return `${names[pl] || pl} v${v}`; }).join(', ')}.`;
}

function renderUpdateBar() {
  const u = state.update || {};
  const bar = $('#update-bar');
  const offer = u.offer;
  const version = offer?.version || u.available;
  const show = !!u.platform && !!version && (u.installWanted || !!offer || !u.snoozed);
  bar.hidden = !show;
  if (!show) return;
  const now = $('#update-now');
  const later = $('#update-later');
  let text;
  if (u.installWanted && u.ready) {
    text = `Nearby v${version} süren aktarım bitince kurulacak; uygulama birkaç saniyeliğine yeniden başlar.`;
  } else if (u.installWanted) {
    text = `Nearby v${version} indiriliyor; hazır olunca kurulacak.`;
  } else if (offer) {
    text = `${offer.fromName} size Nearby v${offer.version} güncellemesini gönderiyor. Güncellemek ister misiniz?`;
  } else if (u.ready) {
    text = `Nearby v${version} hazır. Güncellemek ister misiniz? Uygulama birkaç saniyeliğine yeniden başlar.`;
  } else if (u.source === 'GitHub') {
    text = `Nearby v${version} yayınlandı. Güncellemek ister misiniz?`;
  } else {
    text = `${u.source || 'Ağdaki bir cihaz'} Nearby v${version} kullanıyor. Siz de güncellemek ister misiniz?`;
  }
  $('#update-text').textContent = text;
  now.hidden = !!u.installWanted;
  later.textContent = u.installWanted ? 'Vazgeç' : 'Sonra';
}

/** "Güncelle": paket hazırsa kurar (uygulama yeniden başlar), değilse indirip hazır olunca kurar. */
async function startUpdate() {
  const now = $('#update-now');
  now.disabled = true;
  try {
    const r = await call(state.update?.offer ? 'accept_update_offer' : 'install_update');
    if (r === 'installing') now.textContent = 'Kuruluyor…';
    else if (r === 'waiting') toast('Süren aktarım bitince güncellenecek', { type: 'info' });
    else if (r === 'downloading') toast('Güncelleme indiriliyor; hazır olunca kurulacak', { type: 'info' });
  } catch { /* toast gösterildi */ }
  if (now.textContent !== 'Kuruluyor…') now.disabled = false;
  state.update = await api.invoke('update_state').catch(() => state.update);
  renderUpdateBar();
}

$('#update-now').onclick = startUpdate;
$('#update-later').onclick = async () => {
  const u = state.update || {};
  const version = u.offer?.version || u.available || u.ready;
  await api.invoke('postpone_update', { version }).catch(() => {});
  state.update = await api.invoke('update_state').catch(() => state.update);
  renderUpdateBar();
  toast('Güncelleme yarına ertelendi; Ayarlar → Güncellemeler\'den istediğiniz zaman kurabilirsiniz', { type: 'info', timeout: 6000 });
};

/** Kişi kartındaki "Güncellemeyi gönder" (gerekirse paket önce ağdan ya da GitHub'dan alınır). */
async function sendUpdateTo(peer, btn) {
  btn.disabled = true;
  const label = btn.innerHTML;
  btn.innerHTML = `${ic.up}Hazırlanıyor…`;
  try {
    const r = await call('send_update', { peerId: peer.id });
    toast(r.mode === 'auto'
      ? `${peer.name} v${r.version} paketini ağdan kendiliğinden alıp kuracak (eski sürüm onay sormaz)`
      : `${peer.name} kişisine v${r.version} güncellemesi teklif edildi; onaylarsa kurulacak`, { type: 'success', timeout: 6000 });
  } catch { /* toast gösterildi */ }
  btn.disabled = false;
  btn.innerHTML = label;
}

async function importUpdate(path) {
  try {
    state.update = await call('import_update', { path });
    renderUpdateBar();
    toast(state.update.ready
      ? `v${state.update.ready} paketi doğrulandı. Ağdaki diğer cihazlara da dağıtılacak.`
      : 'Paket doğrulandı ve ağa dağıtılıyor.', { type: 'success', timeout: 7000 });
  } catch { /* toast gösterildi */ }
}

// ───────────────────────────── Profil resmi ─────────────────────────────

/** Yüklenmiş resmi ortadan kare kırpar, küçültür ve JPEG data URL'sine çevirir (≤ ~90 KB). */
function imageToSquare(img, size) {
  const s = Math.min(img.naturalWidth, img.naturalHeight);
  if (!s) throw new Error('Resim boş görünüyor');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
  for (const q of [0.88, 0.75, 0.6, 0.45]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length * 0.75 < 90 * 1024) return url;
  }
  throw new Error('Resim küçültülemedi');
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bu resim biçimi desteklenmiyor. JPEG, PNG, WebP, GIF veya BMP kullanın.'));
    img.src = src;
  });
}

/** Seçilen dosyayı profil resmine çevirir. Dosya data: URL olarak okunur
 *  (uygulamanın güvenlik politikası blob: adreslerinden resim yüklemeye izin vermez). */
async function squareImage(file, size) {
  if (file.size > 25 * 1024 * 1024) throw new Error('Resim çok büyük (en fazla 25 MB)');
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Dosya okunamadı'));
    r.readAsDataURL(file);
  });
  return imageToSquare(await loadImage(dataUrl), size);
}


// ───────────────────────────── Ortak klasörler ─────────────────────────────

const folderIcon = '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const lockIcon = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const shareById = (id) => state.shares.find((s) => s.id === id);
const shareOpen = () => !!state.openShare && !$('#share-view').hidden;
/** Dosya bırakılınca eklenecek ortak klasör (açık ve kilidi açıksa). */
const shareDropTarget = () => {
  const s = shareOpen() && shareById(state.openShare);
  return s && s.canAccess && !s.left ? s : null;
};

function shareStatus(s) {
  if (s.deleted) return 'Klasör sahibi tarafından kapatıldı';
  if (s.left) return 'Bu klasörden ayrıldınız';
  if (!s.canAccess) return 'Şifreli · kilidi açılmadı';
  const sync = s.syncing ? ` · <span class="sync-tag">${s.syncing} dosya eşitleniyor</span>` : '';
  return `${s.members.length} kişi · ${s.fileCount} dosya · ${fmtBytes(s.totalSize)}${sync}`;
}

function renderShares() {
  const list = state.shares;
  $('#shares-empty').hidden = list.length > 0;
  $('#shares').hidden = list.length === 0;
  $('#shares').innerHTML = list.map((s) => `
    <div class="conv ${s.left ? 'left' : ''}" data-share="${esc(s.id)}">
      <div class="avatar folder" style="background:${grad(s.id)}">${s.protected && !s.canAccess ? lockIcon : folderIcon}</div>
      <div class="c-name"><span>${esc(s.name)}</span>${s.protected ? `<span class="c-count" title="Şifreli">${lockIcon.replace('<svg', '<svg style="width:12px;height:12px"')}</span>` : ''}</div>
      <div class="c-time"></div>
      <div class="c-last">${shareStatus(s)}</div>
      <div><button class="icon-btn sm row-del" data-del="${esc(s.id)}" title="${s.admin === myFp() && !s.left && !s.deleted ? 'Klasörü herkes için sil' : 'Klasörü listeden kaldır'}">${ic.trash}</button></div>
    </div>`).join('');
}
$('#shares').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    return confirmShareDelete(del.dataset.del);
  }
  const el = e.target.closest('[data-share]');
  if (el) openShare(el.dataset.share);
});

function onShares(list) {
  state.shares = list;
  renderShares();
  if (state.openShare) {
    if (!shareById(state.openShare)) closeShare();
    else renderShareHead();
  }
}

function openShare(id) {
  if (officeOpen()) closeOffice();
  // Sohbet / oylama açıksa kapat (aynı paneli kullanırlar).
  state.openChat = null;
  $('#chat-view').hidden = true;
  state.openPoll = null;
  $('#poll-view').hidden = true;
  state.openShare = id;
  state.shareFiles = [];
  shareUi.editing = null;
  $('#share-search').value = '';
  $('#share-view').hidden = false;
  renderShareHead();
  loadShareFiles();
}

function closeShare() {
  state.openShare = null;
  $('#share-view').hidden = true;
  setTab('shares');
}
$('#share-back').onclick = closeShare;

function renderShareHead() {
  const s = shareById(state.openShare);
  if (!s) return;
  const icon = $('#share-icon');
  icon.style.background = grad(s.id);
  icon.innerHTML = s.protected && !s.canAccess ? lockIcon : folderIcon;
  $('#share-name').textContent = s.name;
  $('#share-status').innerHTML = s.canAccess && !s.left
    ? `${s.members.length} kişi · ${s.fileCount} dosya${s.syncing ? ` · <span class="sync-tag">${s.syncing} eşitleniyor</span>` : ''}`
    : shareStatus(s);
  const locked = !s.canAccess && !s.left && !s.deleted;
  $('#share-locked').hidden = !locked;
  $('#share-body').hidden = locked;
  const admin = s.admin === myFp();
  $('#share-leave').hidden = false;
  $('#share-leave').title = admin && !s.left ? 'Klasörü herkes için sil' : 'Klasörü sil';
  const canAdd = s.canAccess && !s.left;
  $('#share-add-files').disabled = !canAdd;
  $('#share-add-folder').disabled = !canAdd;
  $('#share-mkdir').disabled = !canAdd;
  $('#share-note').textContent = canAdd
    ? `Dosyaları buraya sürükleyip bırakabilir veya ${FM_DE} klasöre kopyalayabilirsiniz.`
    : s.left ? 'Bu klasör artık eşitlenmiyor; dosyalar bilgisayarınızda kalır.' : '';
}

async function loadShareFiles() {
  const id = state.openShare;
  const s = shareById(id);
  if (!s || (!s.canAccess && !s.left)) {
    state.shareFiles = [];
    renderShareFiles();
    return;
  }
  const files = await api.invoke('share_files', { id }).catch(() => []);
  if (state.openShare !== id) return;
  state.shareFiles = files;
  renderShareFiles();
}

// ── Klasör ağacı ──
// Ortak klasör ağaç olarak gösterilir: klasörler açılıp kapanır, seçili klasör "Ekle" ve
// "Yeni klasör" için hedeftir. Boş klasörler de (arka uçtaki klasör kayıtları) listelenir.
ic.chevron = '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>';
ic.folderPlus = '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M15 10.5v5M12.5 13h5"/></svg>';
ic.rename = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>';
const shareUi = { expanded: new Map(), sel: new Map(), editing: null };
const shareExpanded = (id) => {
  if (!shareUi.expanded.has(id)) shareUi.expanded.set(id, new Set());
  return shareUi.expanded.get(id);
};
const shareSel = () => shareUi.sel.get(state.openShare) || '';
const trLower = (s) => s.toLocaleLowerCase(LOCALE);

function buildShareTree(files) {
  const mk = (name, rel) => ({ name, rel, dirs: new Map(), files: [], count: 0, size: 0, mtime: 0, fullPath: '' });
  const root = mk('', '');
  const ensure = (rel) => {
    let node = root;
    if (!rel) return node;
    let acc = '';
    for (const part of rel.split('/')) {
      acc = acc ? `${acc}/${part}` : part;
      const k = trLower(part);
      if (!node.dirs.has(k)) node.dirs.set(k, mk(part, acc));
      node = node.dirs.get(k);
    }
    return node;
  };
  for (const f of files) {
    if (f.dir) { ensure(f.path).fullPath = f.fullPath; continue; }
    const slash = f.path.lastIndexOf('/');
    ensure(slash >= 0 ? f.path.slice(0, slash) : '').files.push({ ...f, name: f.path.slice(slash + 1) });
  }
  const agg = (n) => {
    n.count = n.files.length;
    n.size = n.files.reduce((t, f) => t + f.size, 0);
    n.mtime = n.files.reduce((t, f) => Math.max(t, f.mtime), 0);
    for (const d of n.dirs.values()) {
      agg(d);
      n.count += d.count;
      n.size += d.size;
      n.mtime = Math.max(n.mtime, d.mtime);
    }
  };
  agg(root);
  return root;
}

function dirFullPath(node) {
  const s = shareById(state.openShare);
  return node.fullPath || (s ? `${s.dir}\\${node.rel.replaceAll('/', '\\')}` : '');
}

function renderShareLoc() {
  const s = shareById(state.openShare);
  const sel = shareSel();
  const parts = sel ? sel.split('/') : [];
  const crumbs = [`<button data-crumb="" class="${sel ? '' : 'on'}">${ic.folder}${esc(s?.name || 'Klasör')}</button>`];
  parts.forEach((p, i) => {
    const rel = parts.slice(0, i + 1).join('/');
    crumbs.push(`<span class="sep">›</span><button data-crumb="${esc(rel)}" class="${i === parts.length - 1 ? 'on' : ''}">${esc(p)}</button>`);
  });
  $('#share-loc').innerHTML = `<span class="loc-label">Hedef:</span>${crumbs.join('')}`;
  $('#share-mkdir').title = `“${sel ? parts.at(-1) : s?.name || 'Klasör'}” içinde yeni klasör oluştur`;
}

function renderShareFiles() {
  const id = state.openShare;
  const q = trLower($('#share-search').value.trim());
  const box = $('#share-files');
  // Seçili klasör silindiyse köke dön.
  const tree = buildShareTree(state.shareFiles);
  const findDir = (rel) => {
    let n = tree;
    for (const p of rel ? rel.split('/') : []) {
      n = n.dirs.get(trLower(p));
      if (!n) return null;
    }
    return n;
  };
  if (shareSel() && !findDir(shareSel())) shareUi.sel.set(id, '');
  renderShareLoc();
  const open = shareExpanded(id);
  const s = shareById(id);
  const canEdit = !!s && s.canAccess && !s.left && !s.deleted;
  const ed = shareUi.editing;
  const matches = (name) => !q || trLower(name).includes(q);
  // Aramada: eşleşen dosya/klasör ve üst klasörleri gösterilir, klasörler açık gelir.
  const visible = (n) => matches(n.name) || n.files.some((f) => matches(f.name)) || [...n.dirs.values()].some(visible);
  const byName = (a, b) => a.name.localeCompare(b.name, LOCALE, { numeric: true, sensitivity: 'base' });
  let rows = 0;
  const LIMIT = 2000;
  const nameCell = (rel, name, kind) => (ed && ed.rel === rel && ed.mode === 'rename'
    ? `<input class="tname-input" data-edit="rename" value="${esc(name)}" spellcheck="false" />`
    : `<span class="tname" title="${esc(rel)}">${esc(name)}</span>`) + (kind === 'dir' ? '' : '');
  const newRow = (parentRel, depth) => (ed && ed.mode === 'mkdir' && ed.rel === parentRel
    ? `<div class="tnode dir editing" style="--d:${depth}"><span class="tchev"></span><span class="ticon">${ic.folder}</span>
        <input class="tname-input" data-edit="mkdir" placeholder="Yeni klasör adı" spellcheck="false" /></div>`
    : '');
  const tools = (rel, isDir, full) => `<span class="tacts">
      ${canEdit && isDir ? `<button class="icon-btn sm" data-tact="mkdir" title="İçinde yeni klasör">${ic.folderPlus}</button>` : ''}
      ${canEdit ? `<button class="icon-btn sm" data-tact="rename" title="Yeniden adlandır (F2)">${ic.rename}</button>` : ''}
      <button class="icon-btn sm" data-reveal="${esc(full)}" title="Klasörde göster">${ic.reveal}</button>
      ${canEdit ? `<button class="icon-btn sm" data-tact="delete" title="Sil">${ic.trash}</button>` : ''}
    </span>`;
  const walk = (node, depth) => {
    let html = newRow(node.rel, depth);
    for (const d of [...node.dirs.values()].sort(byName)) {
      if (q && !visible(d)) continue;
      if (rows++ > LIMIT) break;
      const isOpen = q ? true : open.has(trLower(d.rel));
      const sel = shareSel() === d.rel;
      html += `<div class="tnode dir${isOpen ? ' open' : ''}${sel ? ' sel' : ''}" data-rel="${esc(d.rel)}" data-kind="dir" style="--d:${depth}">
          <span class="tchev">${d.dirs.size || d.files.length ? ic.chevron : ""}</span><span class="ticon">${ic.folder}</span>
          ${nameCell(d.rel, d.name, 'dir')}
          <span class="tmeta">${d.count ? `${d.count} dosya · ${fmtBytes(d.size)}` : 'boş'}</span>
          ${tools(d.rel, true, dirFullPath(d))}
        </div>`;
      if (isOpen) html += walk(d, depth + 1);
    }
    for (const f of [...node.files].sort(byName)) {
      if (!matches(f.name) && !(q && matches(node.name))) continue;
      if (rows++ > LIMIT) break;
      html += `<div class="tnode file" data-rel="${esc(f.path)}" data-kind="file" data-path="${esc(f.fullPath)}" style="--d:${depth}" title="${esc(f.path)} — açmak için çift tıklayın">
          <span class="tchev"></span><span class="ticon">${ic.file}</span>
          ${nameCell(f.path, f.name, 'file')}
          <span class="tmeta">${esc(f.authorName)} · ${esc(shortTime(f.mtime))} · ${fmtBytes(f.size)}</span>
          ${tools(f.path, false, f.fullPath)}
        </div>`;
    }
    return html;
  };
  const html = walk(tree, 0);
  if (!html) {
    box.innerHTML = `<div class="empty small-empty"><p>${q ? 'Eşleşen dosya ya da klasör yok.' : 'Klasör boş. "Yeni klasör" ile alt klasör oluşturabilir, dosya ekleyebilirsiniz; her şey üyelerin bilgisayarına otomatik kopyalanır.'}</p></div>`;
  } else {
    box.innerHTML = html + (rows > LIMIT ? '<div class="more muted small" style="padding:8px">Liste kısaltıldı; aramayı daraltın.</div>' : '');
  }
  const input = box.querySelector('.tname-input');
  if (input) {
    input.focus();
    if (input.dataset.edit === 'rename') {
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, ed.kind === 'file' && dot > 0 ? dot : input.value.length);
    }
  }
}

function startShareEdit(mode, rel, kind) {
  if (mode === 'mkdir' && rel) shareExpanded(state.openShare).add(trLower(rel));
  shareUi.editing = { mode, rel, kind };
  renderShareFiles();
}

async function commitShareEdit(input) {
  const ed = shareUi.editing;
  if (!ed) return;
  const id = state.openShare;
  const name = input.value.trim();
  shareUi.editing = null;
  if (!name) return renderShareFiles();
  try {
    if (ed.mode === 'mkdir') {
      const rel = await call('share_mkdir', { id, parent: ed.rel, name });
      shareUi.sel.set(id, rel);
      if (ed.rel) shareExpanded(id).add(trLower(ed.rel));
      toast(`“${name}” klasörü oluşturuldu; üyelerde de oluşacak`, { type: 'success', timeout: 3000 });
    } else {
      const old = ed.rel.split('/').pop();
      if (name === old) return renderShareFiles();
      const rel = await call('share_rename', { id, path: ed.rel, name });
      // Açık/seçili klasör yolları yeni ada taşınır.
      const exp = shareExpanded(id);
      const from = trLower(ed.rel);
      for (const k of [...exp]) {
        if (k === from || k.startsWith(`${from}/`)) { exp.delete(k); exp.add(trLower(rel) + k.slice(from.length)); }
      }
      const sel = shareSel();
      if (sel === ed.rel || sel.startsWith(`${ed.rel}/`)) shareUi.sel.set(id, rel + sel.slice(ed.rel.length));
    }
    await loadShareFiles();
  } catch {
    renderShareFiles();
  }
}

$('#share-files').addEventListener('keydown', (e) => {
  const input = e.target.closest('.tname-input');
  if (!input) return;
  if (e.key === 'Enter') { e.preventDefault(); commitShareEdit(input); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); shareUi.editing = null; renderShareFiles(); }
});
$('#share-files').addEventListener('focusout', (e) => {
  const input = e.target.closest?.('.tname-input');
  if (input && shareUi.editing) commitShareEdit(input);
});

$('#share-search').addEventListener('input', renderShareFiles);
$('#share-files').addEventListener('click', async (e) => {
  if (e.target.closest('.tname-input')) return;
  const reveal = e.target.closest('[data-reveal]');
  if (reveal) return call('reveal_path', { path: reveal.dataset.reveal });
  const row = e.target.closest('.tnode[data-rel]');
  if (!row) return;
  const rel = row.dataset.rel;
  const kind = row.dataset.kind;
  const act = e.target.closest('[data-tact]')?.dataset.tact;
  if (act === 'mkdir') return startShareEdit('mkdir', rel, kind);
  if (act === 'rename') return startShareEdit('rename', rel, kind);
  if (act === 'delete') {
    const name = rel.split('/').pop();
    const ok = await confirmDialog(kind === 'dir' ? `“${name}” klasörü silinsin mi?` : `“${name}” silinsin mi?`,
      kind === 'dir'
        ? 'Klasör ve içindeki her şey tüm üyelerden silinir. Bu bilgisayarda .nearby\\silinen klasörüne taşınır, kaybolmaz.'
        : 'Dosya tüm üyelerden silinir. Bu bilgisayarda .nearby\\silinen klasörüne taşınır, kaybolmaz.',
      'Sil', true);
    if (!ok) return;
    try {
      await call('share_remove_path', { id: state.openShare, path: rel });
      await loadShareFiles();
    } catch { /* toast gösterildi */ }
    return;
  }
  if (kind === 'dir') {
    // Tıklama: klasörü seçer; seçiliyse ya da ok'a tıklandıysa açar/kapar.
    const exp = shareExpanded(state.openShare);
    const k = trLower(rel);
    const onChevron = !!e.target.closest('.tchev');
    if (onChevron || shareSel() === rel) { if (exp.has(k)) exp.delete(k); else exp.add(k); }
    else exp.add(k);
    shareUi.sel.set(state.openShare, rel);
    renderShareFiles();
  } else {
    // Dosya: seçim üst klasöre geçer.
    shareUi.sel.set(state.openShare, rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
    renderShareLoc();
  }
});
$('#share-files').addEventListener('dblclick', (e) => {
  const row = e.target.closest('.tnode.file[data-path]');
  if (row && !e.target.closest('.tacts, .tname-input')) call('open_path', { path: row.dataset.path });
});
$('#share-files').addEventListener('keydown', (e) => {
  if (e.key !== 'F2' || shareUi.editing) return;
  const row = document.querySelector('#share-files .tnode.sel');
  if (row) startShareEdit('rename', row.dataset.rel, row.dataset.kind);
});
$('#share-loc').addEventListener('click', (e) => {
  const b = e.target.closest('[data-crumb]');
  if (!b) return;
  shareUi.sel.set(state.openShare, b.dataset.crumb);
  renderShareFiles();
});
$('#share-mkdir').onclick = () => startShareEdit('mkdir', shareSel(), 'dir');
$('#share-open').onclick = () => { const s = shareById(state.openShare); if (s) call('open_path', { path: s.dir }); };

async function addToShare(id, paths, target = state.openShare === id ? shareSel() : '') {
  if (!paths?.length) return;
  try {
    const n = await call('share_add_files', { id, paths, target: target || null });
    toast(`${n} dosya ${target ? `“${target.split('/').pop()}” klasörüne` : 'ortak klasöre'} eklendi; üyelere gönderiliyor`, { type: 'success' });
    if (state.openShare === id) loadShareFiles();
  } catch { /* toast gösterildi */ }
}
const pickIntoShare = async (directory) => {
  const id = state.openShare;
  const where = shareSel() ? `“${shareSel().split('/').pop()}” klasörüne` : 'Ortak klasöre';
  const sel = await api.pick({ multiple: true, directory, title: directory ? `${where} eklenecek klasörler` : `${where} eklenecek dosyalar` });
  if (sel) addToShare(id, Array.isArray(sel) ? sel : [sel]);
};
$('#share-add-files').onclick = () => pickIntoShare(false);
$('#share-add-folder').onclick = () => pickIntoShare(true);

async function unlockShare() {
  const id = state.openShare;
  const pass = $('#share-pass').value;
  if (!pass) return $('#share-pass').focus();
  $('#share-unlock').disabled = true;
  $('#share-err').textContent = '';
  try {
    await api.invoke('share_unlock', { id, password: pass });
    $('#share-pass').value = '';
    toast('Kilit açıldı. Dosyalar eşitleniyor…', { type: 'success' });
  } catch (e) {
    $('#share-err').textContent = String(e);
  } finally {
    $('#share-unlock').disabled = false;
  }
}
$('#share-unlock').onclick = unlockShare;
$('#share-pass').addEventListener('keydown', (e) => e.key === 'Enter' && unlockShare());

$('#share-leave').onclick = () => confirmShareDelete(state.openShare);

function confirmShareDelete(id) {
  const s = shareById(id);
  if (!s) return;
  const admin = s.admin === myFp() && !s.left && !s.deleted;
  const active = !s.left && !s.deleted;
  const m = openModal('share-delete', `
    <h3>“${esc(s.name)}” silinsin mi?</h3>
    <p class="lead">${admin
      ? 'Klasörün sahibi sizsiniz. Silerseniz klasör <b>tüm üyeler için kapanır</b> ve eşitleme durur; çevrimdışı olanlara açıldıklarında bildirilir. Diğer üyelerin bilgisayarındaki kopyalar silinmez.'
      : active
        ? 'Klasörden ayrılırsınız ve listenizden kaldırılır. Diğer üyeler kullanmaya devam eder.'
        : 'Klasör listenizden kaldırılır.'}</p>
    <label class="check"><input type="checkbox" id="sd-files" />
      <span>Bu bilgisayardaki dosyaları da sil<br><span class="muted small path">${esc(s.dir)}</span></span></label>
    <div class="err" id="sd-err"></div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn danger" id="sd-go">${admin ? 'Herkes için sil' : 'Sil'}</button>
    </div>`);
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#sd-go').onclick = async () => {
    const deleteFiles = m.querySelector('#sd-files').checked;
    try {
      await api.invoke('share_delete', { id: s.id, deleteFiles });
      state.shares = state.shares.filter((x) => x.id !== s.id);
      closeModal();
      if (state.openShare === s.id) closeShare();
      renderShares();
      toast(deleteFiles ? 'Klasör ve dosyaları silindi' : 'Klasör silindi; dosyalar bilgisayarınızda duruyor', { type: 'success' });
    } catch (e) {
      m.querySelector('#sd-err').textContent = String(e);
    }
  };
}

function passwordFields(prefix) {
  return `
    <div class="row">
      <input class="input" type="password" id="${prefix}-p1" placeholder="Şifre (en az 4 karakter)" autocomplete="new-password" />
      <input class="input" type="password" id="${prefix}-p2" placeholder="Şifre (tekrar)" autocomplete="new-password" />
    </div>`;
}

function readPassword(m, prefix) {
  const p1 = m.querySelector(`#${prefix}-p1`).value;
  const p2 = m.querySelector(`#${prefix}-p2`).value;
  if (!p1 && !p2) return { password: null };
  if (p1 !== p2) return { error: 'Şifreler aynı değil' };
  if (p1.length < 4) return { error: 'Şifre en az 4 karakter olmalı' };
  return { password: p1 };
}

function showShareCreate() {
  const selected = new Set();
  const m = openModal('share-new', `
    <h3>Yeni ortak klasör</h3>
    <p class="lead">Bu klasöre eklenen dosyalar, seçtiğiniz kişilerin bilgisayarına otomatik kopyalanır ve güncel tutulur. Eklemediğiniz kişiler klasörü göremez.</p>
    <div class="field">
      <label for="sh-name">Klasör adı</label>
      <input class="input" id="sh-name" maxlength="40" placeholder="ör. Proje Dosyaları" autofocus />
    </div>
    <div class="field">
      <label>Üyeler</label>
      <div class="recips" id="sh-people"></div>
    </div>
    <div class="field">
      <label class="check" style="padding:0"><input type="checkbox" id="sh-protect" /> <span>Şifre koy (isteğe bağlı)</span></label>
      <div id="sh-pass" hidden>${passwordFields('sh')}
        <span class="help">Üyeler şifreyi bir kez girer; girmeyenlere dosya gönderilmez. Şifre yalnızca sizin bilgisayarınızda (özet olarak) saklanır.</span>
      </div>
      <div class="err" id="sh-err"></div>
    </div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="sh-create" disabled>Klasörü oluştur</button>
    </div>`);
  const people = candidatePeople();
  const render = () => {
    m.querySelector('#sh-people').innerHTML = people.length
      ? people.map((p) => personRow(p, selected.has(p.fingerprint))).join('')
      : '<span class="muted small">Eklenecek kimse yok. Klasörü şimdi oluşturup üyeleri sonra ekleyebilirsiniz.</span>';
    m.querySelector('#sh-create').disabled = !m.querySelector('#sh-name').value.trim();
  };
  m.querySelector('#sh-people').addEventListener('change', (e) => {
    const fp = e.target.closest('.recip')?.dataset.fp;
    if (!fp) return;
    e.target.checked ? selected.add(fp) : selected.delete(fp);
    render();
  });
  m.querySelector('#sh-name').addEventListener('input', render);
  m.querySelector('#sh-protect').onchange = (e) => { m.querySelector('#sh-pass').hidden = !e.target.checked; };
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#sh-create').onclick = async () => {
    let password = null;
    if (m.querySelector('#sh-protect').checked) {
      const r = readPassword(m, 'sh');
      if (r.error || !r.password) { m.querySelector('#sh-err').textContent = r.error || 'Şifre girin'; return; }
      password = r.password;
    }
    try {
      const s = await api.invoke('share_create', { name: m.querySelector('#sh-name').value, members: [...selected], password });
      if (!shareById(s.id)) state.shares = [...state.shares, s];
      closeModal();
      setTab('shares');
      renderShares();
      openShare(s.id);
    } catch (e) {
      m.querySelector('#sh-err').textContent = String(e);
    }
  };
  render();
}
$('#btn-new-share').onclick = showShareCreate;

function showShareSettings() {
  const s = shareById(state.openShare);
  if (!s) return;
  const isAdmin = s.admin === myFp() && !s.left && !s.deleted;
  const removing = new Set();
  const adding = new Set();
  const m = openModal('share-settings', `
    <h3>${esc(s.name)}</h3>
    <p class="lead">${isAdmin ? 'Klasörün sahibi sizsiniz: adı, üyeleri ve şifreyi yönetebilirsiniz.' : 'Klasörü yalnızca oluşturan kişi düzenleyebilir.'}</p>
    ${isAdmin ? `<div class="field"><label for="ss-name">Klasör adı</label><input class="input" id="ss-name" maxlength="40" value="${esc(s.name)}" /></div>` : ''}
    <div class="field">
      <label>Üyeler (${s.members.length})</label>
      <div class="member-list" id="ss-list"></div>
    </div>
    ${isAdmin ? '<div class="field"><label>Üye ekle</label><div class="recips" id="ss-add"></div></div>' : ''}
    ${isAdmin ? `<div class="field">
      <label>Şifre ${s.protected ? '<span class="badge trusted">açık</span>' : ''}</label>
      ${passwordFields('ss')}
      <span class="help">${s.protected ? 'Yeni şifre yazarsanız değişir. Kilidi açmış üyeler erişmeye devam eder.' : 'Şifre koyarsanız, şu anki üyeler erişmeye devam eder; yeni üyeler şifreyi girmelidir.'}</span>
      ${s.protected ? '<button class="link-btn" id="ss-nopass" style="margin-top:6px">Şifreyi kaldır</button>' : ''}
    </div>` : ''}
    <div class="muted small">Yerel klasör: <span class="path">${esc(s.dir)}</span></div>
    <div class="err" id="ss-err"></div>
    <div class="foot">
      <button class="btn ghost" data-close>${isAdmin ? 'Vazgeç' : 'Kapat'}</button>
      ${isAdmin ? '<button class="btn" id="ss-save">Kaydet</button>' : ''}
    </div>`);
  const render = () => {
    m.querySelector('#ss-list').innerHTML = s.members.map((mem) => {
      const me = mem.fingerprint === myFp();
      const online = me || !!peerByFp(mem.fingerprint);
      return `
        <div class="member ${removing.has(mem.fingerprint) ? 'removing' : ''}">
          <span class="avatar" style="background:${grad(mem.fingerprint)}">${face(mem.fingerprint, mem.name)}</span>
          <span class="m-name">${esc(mem.name)}${me ? ' <span class="muted small">(siz)</span>' : ''}
            ${mem.fingerprint === s.admin ? '<span class="badge admin">Sahip</span>' : ''}</span>
          ${online ? '<span class="online-dot" title="Çevrimiçi"></span>' : '<span class="muted small">çevrimdışı</span>'}
          ${isAdmin && !me ? `<button class="icon-btn sm" data-rm="${esc(mem.fingerprint)}" title="${removing.has(mem.fingerprint) ? 'Geri al' : 'Klasörden çıkar'}">${ic.x}</button>` : ''}
        </div>`;
    }).join('');
    if (isAdmin) {
      const people = candidatePeople(new Set(s.members.map((x) => x.fingerprint)));
      m.querySelector('#ss-add').innerHTML = people.length
        ? people.map((p) => personRow(p, adding.has(p.fingerprint))).join('')
        : '<span class="muted small">Eklenebilecek başka kimse yok.</span>';
    }
  };
  m.querySelector('#ss-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    removing.has(b.dataset.rm) ? removing.delete(b.dataset.rm) : removing.add(b.dataset.rm);
    render();
  });
  m.querySelector('#ss-add')?.addEventListener('change', (e) => {
    const fp = e.target.closest('.recip')?.dataset.fp;
    if (!fp) return;
    e.target.checked ? adding.add(fp) : adding.delete(fp);
    render();
  });
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#ss-nopass')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Şifre kaldırılsın mı?', 'Klasördeki tüm üyeler şifre girmeden erişebilir.', 'Kaldır', true))) return;
    await call('share_set_password', { id: s.id, password: null });
    toast('Şifre kaldırıldı', { type: 'success' });
  });
  m.querySelector('#ss-save')?.addEventListener('click', async () => {
    const pw = readPassword(m, 'ss');
    if (pw.error) { m.querySelector('#ss-err').textContent = pw.error; return; }
    try {
      await api.invoke('share_edit', { id: s.id, name: m.querySelector('#ss-name').value, add: [...adding], remove: [...removing] });
      if (pw.password) await api.invoke('share_set_password', { id: s.id, password: pw.password });
      closeModal();
      toast('Klasör güncellendi', { type: 'success' });
    } catch (e) {
      m.querySelector('#ss-err').textContent = String(e);
    }
  });
  render();
}
$('#share-members').onclick = showShareSettings;

// ───────────────────────────── Oylamalar ─────────────────────────────

const pollIcon = '<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>';
const pollById = (id) => state.polls.find((p) => p.id === id);
const pollOpen = () => !!state.openPoll && !$('#poll-view').hidden;
/** Oy bekleyen (açık, katılımcısı olduğum, henüz oy vermediğim) oylama mı? */
const needsMyVote = (p) => p.canVote && p.myVote == null;

function pollWinners(p) {
  const max = Math.max(0, ...p.counts);
  return max > 0 ? p.options.map((o, i) => (p.counts[i] === max ? i : -1)).filter((i) => i >= 0) : [];
}

function pollSummary(p) {
  const total = p.voters.length;
  if (p.closed) {
    const w = pollWinners(p);
    if (!w.length) return 'Sonuçlandı · oy kullanılmadı';
    return w.length === 1 ? `Sonuçlandı · Kazanan: ${p.options[w[0]]}` : `Sonuçlandı · Berabere: ${w.map((i) => p.options[i]).join(', ')}`;
  }
  return `${p.voted.length}/${total} kişi oy kullandı`;
}

function renderPolls() {
  const list = state.polls;
  $('#polls-empty').hidden = list.length > 0;
  $('#polls').hidden = list.length === 0;
  $('#polls').innerHTML = list.map((p) => `
    <div class="conv ${needsMyVote(p) ? 'unread' : ''} ${p.closed ? 'left' : ''}" data-poll="${esc(p.id)}">
      <div class="avatar folder" style="background:${grad(p.id)}">${pollIcon}</div>
      <div class="c-name"><span translate="no">${esc(p.question)}</span></div>
      <div class="c-time">${esc(shortTime(p.createdAt))}</div>
      <div class="c-last">${esc(p.isOwner ? 'Siz' : p.ownerName)} · ${esc(pollSummary(p))}</div>
      <div>${needsMyVote(p) ? '<span class="badge vote">Oy verin</span>' : ''}</div>
    </div>`).join('');
  const waiting = list.filter(needsMyVote).length;
  $('#poll-badge').hidden = waiting === 0;
  $('#poll-badge').textContent = waiting;
}
$('#polls').addEventListener('click', (e) => {
  const el = e.target.closest('[data-poll]');
  if (el) openPoll(el.dataset.poll);
});

function onPolls(list) {
  const before = new Map(state.polls.map((p) => [p.id, p]));
  state.polls = list;
  renderPolls();
  // Uygulama öndeyken de haber ver: yeni oylama / sonuçlanan oylama.
  for (const p of list) {
    const old = before.get(p.id);
    if (!old && !p.isOwner && !p.closed) {
      toast(`${p.ownerName} oylama başlattı: ${p.question}`, { action: 'Oy ver', timeout: 8000, onAction: () => openPoll(p.id) });
    } else if (old && !old.closed && p.closed && !p.isOwner) {
      toast(`Oylama sonuçlandı: ${p.question}`, { action: 'Gör', timeout: 8000, onAction: () => openPoll(p.id) });
    }
  }
  if (state.openPoll) {
    if (!pollById(state.openPoll)) closePoll();
    else renderPoll();
  }
}

function openPoll(id) {
  if (officeOpen()) closeOffice();
  state.openChat = null;
  $('#chat-view').hidden = true;
  state.openShare = null;
  $('#share-view').hidden = true;
  state.openPoll = id;
  setTab('polls');
  $('#poll-view').hidden = false;
  renderPoll();
  const p = pollById(id);
  if (p && !p.seen) api.invoke('poll_mark_seen', { id }).catch(() => {});
}

function closePoll() {
  state.openPoll = null;
  $('#poll-view').hidden = true;
  setTab('polls');
}
$('#poll-back').onclick = closePoll;

function renderPoll() {
  const p = pollById(state.openPoll);
  if (!p) return;
  $('#poll-icon').style.background = grad(p.id);
  $('#poll-status').textContent = p.closed ? 'Sonuçlandı' : `${p.voted.length}/${p.voters.length} oy kullanıldı`;
  $('#poll-question').textContent = p.question;
  $('#poll-meta').innerHTML = `
    <span class="avatar" style="background:${grad(p.owner)}">${face(p.owner, p.ownerName)}</span>
    ${esc(p.isOwner ? 'Siz' : p.ownerName)} açtı · ${esc(shortTime(p.createdAt))}
    ${p.anonymous ? ' · <span title="Kimin neye oy verdiği görünmez">gizli oylama</span>' : ''}`;
  const total = p.counts.reduce((a, b) => a + b, 0);
  const winners = p.closed ? pollWinners(p) : [];
  const nameOf = (fp) => p.voters.find((v) => v.fingerprint === fp)?.name || '?';
  $('#poll-options').innerHTML = p.options.map((o, i) => {
    const count = p.counts[i] || 0;
    const pct = total ? Math.round((count / total) * 100) : 0;
    const names = p.anonymous ? [] : p.ballots.filter((b) => b.option === i).map((b) => nameOf(b.fingerprint));
    return `
      <button class="popt ${p.myVote === i ? 'mine' : ''} ${winners.includes(i) ? 'winner' : ''}" data-opt="${i}" ${p.canVote ? '' : 'disabled'}>
        <span class="fill" style="width:${pct}%"></span>
        <span class="radio"></span>
        <span class="otext">${esc(o)}</span>
        <span class="ocount">${count} oy · %${pct}</span>
        ${names.length ? `<span class="onames">${esc(names.join(', '))}</span>` : ''}
      </button>`;
  }).join('');
  const chips = p.voters.map((v) => `
    <span class="chip ${p.voted.includes(v.fingerprint) ? 'done' : ''}" title="${p.voted.includes(v.fingerprint) ? 'Oy kullandı' : 'Henüz oy kullanmadı'}">
      <span class="avatar" style="background:${grad(v.fingerprint)}">${face(v.fingerprint, v.name)}</span>${esc(v.fingerprint === myFp() ? 'Siz' : v.name)}${p.voted.includes(v.fingerprint) ? ' ✓' : ''}
    </span>`).join('');
  $('#poll-voters').innerHTML = `Katılımcılar <div class="chips">${chips}</div>`;
  let note = '';
  if (p.canVote) note = p.votePending ? 'Oyunuz iletiliyor… (oylamayı açan kişi çevrimiçi olunca ulaşır)' : p.myVote == null ? 'Bir seçeneğe tıklayarak oy verin.' : 'Oy verdiniz. Kapanana kadar değiştirebilirsiniz.';
  else if (!p.closed) note = 'Bu oylamada oy kullanmıyorsunuz; sonucu takip edebilirsiniz.';
  else note = 'Oylama sonuçlandı.';
  $('#poll-foot').innerHTML = `<span>${esc(note)}</span><span class="spacer"></span>
    ${p.isOwner && !p.closed ? '<button class="btn small" id="poll-close">Oylamayı bitir</button>' : ''}`;
  $('#poll-close')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Oylama bitirilsin mi?', 'Artık oy verilemez; sonuç tüm katılımcılara gönderilir.', 'Bitir'))) return;
    await call('poll_close', { id: p.id });
  });
  $('#poll-remove').title = p.isOwner && !p.closed ? 'Oylamayı bitir ve listeden kaldır' : 'Listeden kaldır';
}

$('#poll-options').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-opt]');
  const p = pollById(state.openPoll);
  if (!b || !p || !p.canVote) return;
  const option = Number(b.dataset.opt);
  if (p.myVote === option) return;
  await call('poll_vote', { id: p.id, option }).catch(() => {});
});

$('#poll-remove').onclick = async () => {
  const p = pollById(state.openPoll);
  if (!p) return;
  const ok = await confirmDialog(
    'Oylama listeden kaldırılsın mı?',
    p.isOwner && !p.closed ? 'Oylama açık; kaldırırsanız önce bitirilir ve sonuç katılımcılara gönderilir.' : 'Yalnızca sizin listenizden kaldırılır.',
    'Kaldır', true);
  if (!ok) return;
  await call('poll_remove', { id: p.id });
  closePoll();
};

function showPollCreate() {
  const selected = new Set();
  let options = ['', ''];
  const m = openModal('poll-new', `
    <h3>Yeni oylama</h3>
    <p class="lead">Eklediğiniz kişilere bildirim gider. Sonucu tüm katılımcılar canlı olarak görür.</p>
    <div class="field">
      <label for="pl-q">Soru</label>
      <input class="input" id="pl-q" maxlength="200" placeholder="ör. Cuma öğle yemeği nerede?" autofocus />
    </div>
    <div class="field">
      <label>Seçenekler</label>
      <div id="pl-opts"></div>
      <button class="link-btn" id="pl-add">+ Seçenek ekle</button>
    </div>
    <div class="field">
      <div class="label-row"><label>Oy verecek kişiler</label><button class="link-btn" id="pl-all"></button></div>
      <div class="recips" id="pl-people"></div>
    </div>
    <label class="check"><input type="checkbox" id="pl-me" checked /> <span>Ben de oy kullanacağım</span></label>
    <label class="check"><input type="checkbox" id="pl-anon" /> <span>Gizli oylama <span class="muted small">(kimin neye oy verdiği görünmez, yalnızca sayılar)</span></span></label>
    <div class="err" id="pl-err"></div>
    <div class="foot">
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="pl-create">Oylamayı başlat</button>
    </div>`);
  const people = candidatePeople();
  const renderOpts = () => {
    m.querySelector('#pl-opts').innerHTML = options.map((o, i) => `
      <div class="opt-row">
        <input class="input" data-i="${i}" maxlength="80" placeholder="Seçenek ${i + 1}" value="${esc(o)}" />
        ${options.length > 2 ? `<button class="icon-btn sm" data-del="${i}" title="Seçeneği sil">${ic.x}</button>` : ''}
      </div>`).join('');
    m.querySelector('#pl-add').hidden = options.length >= 10;
  };
  const renderPeople = () => {
    m.querySelector('#pl-people').innerHTML = people.length
      ? people.map((p) => personRow(p, selected.has(p.fingerprint))).join('')
      : '<span class="muted small">Eklenecek kimse yok. Ağda başka bir Nearby görünmeli.</span>';
    m.querySelector('#pl-all').textContent = people.length && selected.size === people.length ? 'Hiçbirini seçme' : 'Tümünü seç';
  };
  m.querySelector('#pl-opts').addEventListener('input', (e) => {
    const i = e.target.dataset.i;
    if (i != null) options[Number(i)] = e.target.value;
  });
  m.querySelector('#pl-opts').addEventListener('click', (e) => {
    const d = e.target.closest('[data-del]');
    if (d) { options.splice(Number(d.dataset.del), 1); renderOpts(); }
  });
  m.querySelector('#pl-add').onclick = () => {
    options.push('');
    renderOpts();
    m.querySelector(`#pl-opts [data-i="${options.length - 1}"]`).focus();
  };
  m.querySelector('#pl-people').addEventListener('change', (e) => {
    const fp = e.target.closest('.recip')?.dataset.fp;
    if (!fp) return;
    e.target.checked ? selected.add(fp) : selected.delete(fp);
    renderPeople();
  });
  m.querySelector('#pl-all').onclick = () => {
    if (selected.size === people.length) selected.clear(); else people.forEach((p) => selected.add(p.fingerprint));
    renderPeople();
  };
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#pl-create').onclick = async () => {
    const err = m.querySelector('#pl-err');
    const question = m.querySelector('#pl-q').value.trim();
    const opts = options.map((o) => o.trim()).filter(Boolean);
    if (!question) { err.textContent = 'Soruyu yazın'; return; }
    if (opts.length < 2) { err.textContent = 'En az iki seçenek yazın'; return; }
    if (!selected.size) { err.textContent = 'Oy verecek en az bir kişi seçin'; return; }
    try {
      const p = await api.invoke('poll_create', {
        question, options: opts, voters: [...selected],
        includeMe: m.querySelector('#pl-me').checked, anonymous: m.querySelector('#pl-anon').checked,
      });
      if (!pollById(p.id)) state.polls = [p, ...state.polls];
      closeModal();
      renderPolls();
      openPoll(p.id);
    } catch (e) {
      err.textContent = String(e);
    }
  };
  renderOpts();
  renderPeople();
}
$('#btn-new-poll').onclick = showPollCreate;

function onPollNew({ id, wasFront, dnd }) {
  // Pencere arkadaydı ve kabuk öne getirdi: oylamayı doğrudan aç. Uygulama zaten öndeyken
  // kullanıcının yaptığı iş bölünmesin diye yalnızca bildirim (toast) gösterilir.
  if (wasFront || dnd || lockVisible() || modalKind) return;
  onNotificationClick({ view: 'polls', id });
}

// ───────────────────────────── Durum ─────────────────────────────
// Müsait / Meşgul / Odakta / Dışarıda. Elle seçilir; "Müsait"teyken 10 dakika işlem
// yapılmazsa arka uç kendiliğinden "Dışarıda" yapar. "Odakta" iken bildirimler susar.

const STATUS = {
  '': { label: 'Müsait', icon: '🟢', help: 'Herkes ulaşabilir' },
  busy: { label: 'Meşgul', icon: '⏳', help: 'Meşgulüm, geç dönebilirim' },
  focus: { label: 'Odakta', icon: '🎧', help: 'Bildirimler susar (adınız geçince gelir)' },
  away: { label: 'Dışarıda', icon: '☕', help: 'Bilgisayar başında değilim' },
};
const statusOf = (s) => STATUS[s] || STATUS[''];
const myStatus = () => state.myStatus ?? state.device?.status ?? '';

function renderMyStatus() {
  const s = myStatus();
  $('#me').dataset.status = s;
  const el = $('#me-status');
  el.textContent = s ? `${statusOf(s).icon} ${statusOf(s).label}` : '';
  el.hidden = !s;
  el.title = s === 'away' && !state.settings?.status ? '10 dakikadır işlem yapılmadı' : '';
}

function statusChip(s) {
  return s ? `<span class="st-chip st-${esc(s)}">${statusOf(s).icon} ${esc(statusOf(s).label)}</span>` : '';
}

function closeStatusMenu() {
  document.getElementById('status-menu')?.remove();
  document.removeEventListener('mousedown', statusMenuOutside, true);
}
function statusMenuOutside(e) {
  if (!e.target.closest('#status-menu') && !e.target.closest('#me')) closeStatusMenu();
}
function showStatusMenu() {
  closeStatusMenu();
  const cur = state.settings?.status || '';
  const pop = document.createElement('div');
  pop.className = 'status-menu';
  pop.id = 'status-menu';
  pop.innerHTML = `<div class="sm-head">Durumunuz</div>${Object.entries(STATUS).map(([k, v]) => `
    <button data-status="${k}" class="${cur === k ? 'on' : ''}"><span class="sm-ic">${v.icon}</span>
      <span class="sm-txt"><b>${esc(v.label)}</b><small>${esc(v.help)}</small></span></button>`).join('')}
    <div class="sm-sep"></div>
    <button data-settings><span class="sm-ic">⚙️</span><span class="sm-txt"><b>Ayarlar</b></span></button>`;
  document.body.appendChild(pop);
  pop.querySelector('[data-settings]').onclick = () => { closeStatusMenu(); showSettings(); };
  const r = $('#me').getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 270, r.left))}px`;
  pop.style.top = `${r.bottom + 6}px`;
  pop.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-status]');
    if (!b) return;
    closeStatusMenu();
    try {
      state.settings = await call('set_status', { status: b.dataset.status });
      state.myStatus = b.dataset.status;
      renderMyStatus();
      officeSyncPeople();
      toast(`Durumunuz: ${statusOf(b.dataset.status).icon} ${statusOf(b.dataset.status).label}`, { type: 'success', timeout: 2500 });
    } catch { /* toast gösterildi */ }
  });
  setTimeout(() => document.addEventListener('mousedown', statusMenuOutside, true), 0);
}
$('#me').addEventListener('click', () => (document.getElementById('status-menu') ? closeStatusMenu() : showStatusMenu()));
$('#me').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showStatusMenu(); }
});

// ───────────────────────────── Sohbet: tepki, yanıt, düzenleme, arama, @bahsetme ─────────────────────────────

const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🎉', '🔥'];
const chatx = { reply: null, edit: null, search: '', hit: -1, mention: null };
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
ic.reply = '<svg viewBox="0 0 24 24"><path d="M10 8 5 12l5 4M5 12h9a5 5 0 0 1 5 5v1"/></svg>';
ic.edit = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>';
ic.smile = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 2 3.5 2 3.5-2 3.5-2M9 9.5h.01M15 9.5h.01"/></svg>';
ic.pin = '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 4 4H6l4-4z"/><path d="M12 14v7"/></svg>';

// ── Sabitlenen mesajlar: sohbetin üstündeki şerit. Tıklayınca mesaja gider, sonraki sabitlenene geçer.
let pinIdx = 0;
function renderPinBar(list = state.history.get(state.openChat) || []) {
  const bar = $('#pin-bar');
  const pins = list.filter((m) => m.pinned && !m.deleted).sort((a, b) => b.at - a.at);
  bar.hidden = !pins.length;
  if (!pins.length) { bar.innerHTML = ''; return; }
  if (pinIdx >= pins.length) pinIdx = 0;
  const m = pins[pinIdx];
  const text = m.file ? `📎 ${m.file.title}` : m.text;
  bar.innerHTML = `
    <span class="pin-ic">${ic.pin}</span>
    <button class="pin-main" data-pin-go="${esc(m.id)}" title="Mesaja git${pins.length > 1 ? ' · tıklayınca sonraki sabitlenene geçer' : ''}">
      <b>Sabitlenen mesaj${pins.length > 1 ? ` <i>${pinIdx + 1}/${pins.length}</i>` : ''}</b>
      <span>${esc(text.replace(/\s+/g, ' ').slice(0, 160))}</span>
    </button>
    ${m.pinnedBy ? `<span class="pin-by" title="Sabitleyen">${esc(m.pinnedBy)}</span>` : ''}
    <button class="icon-btn sm" data-unpin="${esc(m.id)}" title="Sabitlemeyi kaldır (herkesten)">${ic.x}</button>`;
}
$('#pin-bar').addEventListener('click', (e) => {
  const go = e.target.closest('[data-pin-go]');
  if (go) {
    jumpTo(go.dataset.pinGo);
    pinIdx += 1;
    renderPinBar();
    return;
  }
  const un = e.target.closest('[data-unpin]');
  if (un) call('chat_pin', { key: state.openChat, id: un.dataset.unpin, on: false }).catch(() => {});
});

// ── Tüm sohbetlerde arama (Mesajlar sekmesi). Sonuca tıklayınca sohbet açılır ve mesaja gidilir.
// (gsearch durumu dosyanın başında tanımlı: renderConvs de kullanır.)
/** Metni kaçışlayıp aranan parçaları <mark> ile işaretler. */
function markHits(text, q) {
  if (!q) return esc(text);
  const re = new RegExp(reEsc(q), 'giu');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += `${esc(text.slice(last, m.index))}<mark>${esc(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}
function renderSearchHits(hits) {
  const box = $('#search-hits');
  const active = gsearch.q.length >= 2;
  box.hidden = !active;
  $('#convs').hidden = active;
  if (active) $('#convs-empty').hidden = true;
  else { renderConvs(); return; }
  if (!hits) { box.innerHTML = '<div class="sh-note">Aranıyor…</div>'; return; }
  box.innerHTML = hits.length
    ? `<div class="sh-note">${hits.length >= 80 ? 'En yeni 80 sonuç' : `${hits.length} sonuç`}</div>${hits.map((h) => {
      const who = h.outgoing ? 'Siz' : (h.group ? h.senderName : '');
      return `<button class="sh-row" data-key="${esc(h.key)}" data-id="${esc(h.id)}" data-name="${esc(h.name)}">
        <span class="avatar sm" style="background:${grad(h.key)}">${h.group ? ic.users : face(h.key, h.name)}</span>
        <span class="sh-main">
          <span class="sh-top"><b>${esc(h.name)}</b><time>${esc(shortTime(h.at))}</time></span>
          <span class="sh-text">${h.file ? '📎 ' : ''}${who ? `<i>${esc(who)}:</i> ` : ''}${markHits(h.snippet, gsearch.q)}</span>
        </span>
      </button>`;
    }).join('')}`
    : `<div class="empty small-empty"><h3>Sonuç yok</h3><p>“${esc(gsearch.q)}” hiçbir sohbette geçmiyor.</p></div>`;
}
async function runGlobalSearch() {
  const seq = ++gsearch.seq;
  const hits = await api.invoke('chat_search', { query: gsearch.q }).catch(() => []);
  if (seq === gsearch.seq) renderSearchHits(hits);
}
$('#conv-search').addEventListener('input', (e) => {
  gsearch.q = e.target.value.trim();
  clearTimeout(gsearch.timer);
  if (gsearch.q.length < 2) { gsearch.seq++; renderSearchHits([]); return; }
  renderSearchHits(null);
  gsearch.timer = setTimeout(runGlobalSearch, 180);
});
$('#conv-search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.value) { e.preventDefault(); e.stopPropagation(); e.target.value = ''; e.target.dispatchEvent(new Event('input')); }
});
$('#search-hits').addEventListener('click', async (e) => {
  const row = e.target.closest('.sh-row');
  if (!row) return;
  await openChat(row.dataset.key, row.dataset.name);
  // Sohbet çizildikten sonra mesaja git.
  requestAnimationFrame(() => jumpTo(row.dataset.id));
});

function resetChatExtras() {
  pinIdx = 0;
  chatx.reply = null;
  chatx.edit = null;
  chatx.search = '';
  chatx.hit = -1;
  $('#chat-searchbar').hidden = true;
  $('#chat-search-input').value = '';
  $('#mention-pop').hidden = true;
  renderReplyBar();
}

function searchRegex() {
  return chatx.search ? new RegExp(reEsc(chatx.search), 'giu') : null;
}

// Sohbetteki bağlantılar: yalnızca http(s):// ve www. ile başlayanlar. Bağlantının görünen metni
// adresin kendisidir (başka bir yazının arkasına gizlenemez); tıklanınca arka uç adresi yeniden
// denetleyip varsayılan tarayıcıda açar. Sondaki noktalama bağlantıya dahil edilmez.
const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/giu;
function trimLink(url) {
  let u = url.replace(/[.,;:!?…'"]+$/u, '');
  // "(bkz. https://a.com/x)" gibi: eşi olmayan kapanış parantezi bağlantıya ait değildir.
  for (const [o, c] of [['(', ')'], ['[', ']'], ['{', '}']]) {
    while (u.endsWith(c) && u.split(c).length > u.split(o).length) u = u.slice(0, -1);
  }
  return u;
}

/** Mesaj metni: bağlantılar tıklanabilir, grupta @ad vurgulanır, aramada eşleşmeler işaretlenir. */
function messageBody(text, key, hitRe) {
  let out = '';
  let last = 0;
  for (const mm of text.matchAll(LINK_RE)) {
    const url = trimLink(mm[0]);
    if (!url.includes('.')) continue;
    out += messageSpan(text.slice(last, mm.index), key, hitRe);
    out += `<a class="msg-link" data-url="${esc(url)}" title="${esc(url)}" tabindex="0">${messageSpan(url, null, hitRe)}</a>`;
    last = mm.index + url.length;
  }
  return out + messageSpan(text.slice(last), key, hitRe);
}

function messageSpan(text, key, hitRe) {
  if (!text) return '';
  if (hitRe) {
    let out = '';
    let last = 0;
    for (const mm of text.matchAll(hitRe)) {
      out += `${esc(text.slice(last, mm.index))}<mark>${esc(mm[0])}</mark>`;
      last = mm.index + mm[0].length;
    }
    return out + esc(text.slice(last));
  }
  const g = groupOf(key);
  if (!g || !text.includes('@')) return esc(text);
  const names = [...new Set([...g.members.map((x) => x.name), 'herkes'])].filter(Boolean).sort((a, b) => b.length - a.length);
  const re = new RegExp(`@(${names.map(reEsc).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  let out = '';
  let last = 0;
  for (const mm of text.matchAll(re)) {
    out += `${esc(text.slice(last, mm.index))}<span class="mention">${esc(mm[0])}</span>`;
    last = mm.index + mm[0].length;
  }
  return out + esc(text.slice(last));
}

function reactionsHtml(m) {
  if (!m.reactions?.length) return '';
  const me = myFp();
  const by = new Map();
  for (const r of m.reactions) by.set(r.emoji, [...(by.get(r.emoji) || []), r.fp]);
  return `<div class="reactions">${[...by].map(([emo, fps]) => `<button class="react-pill${fps.includes(me) ? ' mine' : ''}" data-react="${esc(emo)}"
    title="${esc(fps.map((f) => (f === me ? 'Siz' : officeName(f))).join(', '))}">${esc(emo)}<span>${fps.length}</span></button>`).join('')}</div>`;
}

function msgTools(m) {
  const own = m.outgoing;
  return `<div class="msg-tools">
    <button data-mt="react" title="Tepki ver">${ic.smile}</button>
    <button data-mt="reply" title="Yanıtla">${ic.reply}</button>
    <button data-mt="pin" class="${m.pinned ? 'on' : ''}" title="${m.pinned ? 'Sabitlemeyi kaldır' : 'Sohbette sabitle (herkes görür)'}">${ic.pin}</button>
    ${own ? `<button data-mt="edit" title="Düzenle">${ic.edit}</button><button data-mt="delete" title="Herkesten sil">${ic.trash}</button>` : ''}
    <button data-copy title="Kopyala">${ic.copy}</button>
  </div>`;
}

function textMessageHtml(m, dir, first, sender, hitRe) {
  const id = esc(m.id);
  if (m.deleted) {
    return `<div class="msg ${dir}${first ? ' first' : ''} deleted" data-id="${id}">${sender}
      <div class="bubble-row"><div class="bubble"><i class="deleted-text">🚫 Bu mesaj silindi</i></div></div>
      <div class="meta">${esc(fmtTime(m.at))}</div></div>`;
  }
  const quote = m.reply
    ? `<div class="quote" data-jump="${esc(m.reply.id)}"><b>${esc(m.reply.name || '')}</b><span>${esc(m.reply.text || '…')}</span></div>`
    : '';
  const hit = hitRe && new RegExp(hitRe.source, 'iu').test(m.text);
  return `
    <div class="msg ${dir}${first ? ' first' : ''}${m.status === 'failed' ? ' failed' : ''}${m.mention ? ' mentioned' : ''}${hit ? ' hit' : ''}" data-id="${id}">
      ${sender}
      <div class="bubble-row"><div class="bubble" translate="no">${quote}${messageBody(m.text, state.openChat, hit ? hitRe : null)}</div>${msgTools(m)}</div>
      ${reactionsHtml(m)}
      <div class="meta">${m.pinned ? `<span class="pin-mark" title="${esc(m.pinnedBy ? `Sabitleyen: ${m.pinnedBy}` : 'Sabitlendi')}">${ic.pin}</span>` : ''}${m.edited ? '<span class="edited">düzenlendi</span> · ' : ''}${esc(fmtTime(m.at))}${m.outgoing ? statusMeta(m) : ''}</div>
    </div>`;
}

const msgById = (id) => (state.history.get(state.openChat) || []).find((x) => x.id === id);

function closeReactPicker() {
  document.getElementById('react-pop')?.remove();
  document.removeEventListener('mousedown', reactOutside, true);
}
function reactOutside(e) {
  if (!e.target.closest('#react-pop')) closeReactPicker();
}
function showReactPicker(anchor, id) {
  closeReactPicker();
  const mine = msgById(id)?.reactions?.find((r) => r.fp === myFp())?.emoji;
  const pop = document.createElement('div');
  pop.className = 'react-pop';
  pop.id = 'react-pop';
  pop.innerHTML = REACTIONS.map((e) => `<button data-pick="${e}" class="${e === mine ? 'on' : ''}">${e}</button>`).join('');
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left + r.width / 2 - pop.offsetWidth / 2))}px`;
  pop.style.top = `${Math.max(8, r.top - pop.offsetHeight - 6)}px`;
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    closeReactPicker();
    toggleReaction(id, b.dataset.pick);
  });
  setTimeout(() => document.addEventListener('mousedown', reactOutside, true), 0);
}
async function toggleReaction(id, emoji) {
  const key = state.openChat;
  const mine = msgById(id)?.reactions?.find((r) => r.fp === myFp())?.emoji;
  await call('chat_react', { key, id, emoji: mine === emoji ? '' : emoji }).catch(() => {});
}

function startReply(m) {
  if (chatx.edit) $('#composer').value = '';
  chatx.edit = null;
  const name = m.outgoing ? 'Kendinizi' : (m.senderName || state.chats.get(state.openChat)?.name || '');
  chatx.reply = { id: m.id, name, text: m.text };
  renderReplyBar();
  $('#composer').focus();
}
function startEdit(m) {
  chatx.reply = null;
  chatx.edit = { id: m.id };
  const ta = $('#composer');
  ta.value = m.text;
  autoGrow();
  updateComposerNote();
  renderReplyBar();
  ta.disabled = false;
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  $('#chat-send').disabled = false;
}
function cancelCompose() {
  if (chatx.edit) {
    $('#composer').value = '';
    autoGrow();
    updateComposerNote();
    $('#chat-send').disabled = true;
  }
  chatx.reply = null;
  chatx.edit = null;
  renderReplyBar();
  renderChatHead();
}
function renderReplyBar() {
  const bar = $('#reply-bar');
  const r = chatx.edit
    ? { title: '✎ Mesajı düzenliyorsunuz', text: 'Enter: kaydet · Esc: vazgeç' }
    : chatx.reply ? { title: `↩ ${chatx.reply.name} yanıtlıyorsunuz`, text: chatx.reply.text } : null;
  bar.hidden = !r;
  bar.classList.toggle('editing', !!chatx.edit);
  if (r) {
    $('#reply-title').textContent = r.title;
    $('#reply-text').textContent = r.text.replace(/\s+/g, ' ').slice(0, 180);
  }
}
$('#reply-cancel').onclick = cancelCompose;

function jumpTo(id) {
  const el = document.querySelector(`#messages .msg[data-id="${CSS.escape(id)}"]`);
  if (!el) return toast('Alıntılanan mesaj bu sohbette artık yok', { timeout: 2500 });
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

$('#messages').addEventListener('click', async (e) => {
  const pill = e.target.closest('[data-react]');
  const msgEl = e.target.closest('.msg');
  if (pill && msgEl) return toggleReaction(msgEl.dataset.id, pill.dataset.react);
  const q = e.target.closest('[data-jump]');
  if (q) return jumpTo(q.dataset.jump);
  const t = e.target.closest('[data-mt]');
  if (!t || !msgEl) return;
  const m = msgById(msgEl.dataset.id);
  if (!m) return;
  if (t.dataset.mt === 'react') showReactPicker(t, m.id);
  if (t.dataset.mt === 'reply') startReply(m);
  if (t.dataset.mt === 'pin') {
    call('chat_pin', { key: state.openChat, id: m.id, on: !m.pinned })
      .then(() => { if (!m.pinned) toast('Mesaj sabitlendi · sohbetteki herkes üstte görür', { type: 'success', timeout: 2500 }); })
      .catch(() => {});
  }
  if (t.dataset.mt === 'edit') startEdit(m);
  if (t.dataset.mt === 'delete') {
    const ok = await confirmDialog('Mesaj herkesten silinsin mi?', 'Mesaj sizde ve karşı tarafta "Bu mesaj silindi" olarak görünür.', 'Herkesten sil', true);
    if (ok) call('chat_delete', { key: state.openChat, id: m.id }).catch(() => {});
  }
});
$('#messages').addEventListener('dblclick', (e) => {
  // Çift tıklama hızlı 👍
  const el = e.target.closest('.msg:not(.deleted):not(.file-msg)');
  if (el && !e.target.closest('.msg-tools, .reactions, .quote') && !window.getSelection()?.toString()) toggleReaction(el.dataset.id, '👍');
});

// ── Arama ──
function openSearch() {
  if (!chatOpen()) return;
  $('#chat-searchbar').hidden = false;
  const i = $('#chat-search-input');
  i.focus();
  i.select();
}
function closeSearch() {
  $('#chat-searchbar').hidden = true;
  $('#chat-search-input').value = '';
  chatx.search = '';
  chatx.hit = -1;
  renderMessages(true);
}
function updateSearchHits() {
  const hits = [...document.querySelectorAll('#messages .msg.hit')];
  $('#chat-search-count').textContent = chatx.search ? (hits.length ? `${Math.max(0, chatx.hit) + 1}/${hits.length}` : 'Sonuç yok') : '';
  return hits;
}
function stepSearch(d) {
  const hits = [...document.querySelectorAll('#messages .msg.hit')];
  if (!hits.length) return updateSearchHits();
  chatx.hit = chatx.hit < 0 ? hits.length - 1 : (chatx.hit + d + hits.length) % hits.length;
  hits.forEach((h, i) => h.classList.toggle('hit-cur', i === chatx.hit));
  hits[chatx.hit].scrollIntoView({ block: 'center' });
  updateSearchHits();
}
$('#chat-search').onclick = () => ($('#chat-searchbar').hidden ? openSearch() : closeSearch());
$('#chat-search-close').onclick = closeSearch;
$('#chat-search-next').onclick = () => stepSearch(1);
$('#chat-search-prev').onclick = () => stepSearch(-1);
$('#chat-search-input').addEventListener('input', (e) => {
  chatx.search = e.target.value.trim();
  chatx.hit = -1;
  renderMessages();
  stepSearch(0);
});
$('#chat-search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); stepSearch(e.shiftKey ? -1 : 1); }
});

// ── @bahsetme ──
function mentionQuery() {
  const ta = $('#composer');
  const pos = ta.selectionStart;
  const m = ta.value.slice(0, pos).match(/(^|\s)@([\p{L}\p{N}._-]{0,30})$/u);
  return m ? { start: pos - m[2].length - 1, end: pos, q: m[2] } : null;
}
function updateMentionPop() {
  const pop = $('#mention-pop');
  const g = groupOf(state.openChat);
  const mq = g && !chatx.edit ? mentionQuery() : null;
  if (!mq) { pop.hidden = true; chatx.mention = null; return; }
  const q = mq.q.toLocaleLowerCase('tr');
  const names = [...g.members.filter((x) => x.fingerprint !== myFp()).map((x) => x.name), 'herkes'];
  const opts = names.filter((n) => n.toLocaleLowerCase('tr').includes(q)).slice(0, 6);
  if (!opts.length) { pop.hidden = true; chatx.mention = null; return; }
  const sel = Math.min(chatx.mention?.sel || 0, opts.length - 1);
  chatx.mention = { ...mq, opts, sel };
  pop.innerHTML = opts.map((n, i) => `<button data-mention="${esc(n)}" class="${i === sel ? 'on' : ''}">${n === 'herkes' ? '📣 @herkes' : `@${esc(n)}`}</button>`).join('');
  pop.hidden = false;
}
function insertMention(name) {
  const ta = $('#composer');
  const { start, end } = chatx.mention;
  ta.value = `${ta.value.slice(0, start)}@${name} ${ta.value.slice(end)}`;
  const p = start + name.length + 2;
  ta.setSelectionRange(p, p);
  $('#mention-pop').hidden = true;
  chatx.mention = null;
  ta.focus();
  autoGrow();
}
$('#mention-pop').addEventListener('mousedown', (e) => {
  const b = e.target.closest('[data-mention]');
  if (!b) return;
  e.preventDefault();
  insertMention(b.dataset.mention);
});
$('#composer').addEventListener('input', updateMentionPop);
$('#composer').addEventListener('click', updateMentionPop);
// Yakalama aşamasında: Enter gönderiminden önce çalışsın.
$('#composer').addEventListener('keydown', (e) => {
  const mm = chatx.mention;
  if (mm && !$('#mention-pop').hidden) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopImmediatePropagation();
      mm.sel = (mm.sel + (e.key === 'ArrowDown' ? 1 : -1) + mm.opts.length) % mm.opts.length;
      updateMentionPop();
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
      insertMention(mm.opts[mm.sel]);
      return;
    }
  }
  if (e.key === 'ArrowUp' && !$('#composer').value && !chatx.edit) {
    // Boş kutuda ↑: son mesajımı düzenle
    const last = [...(state.history.get(state.openChat) || [])].reverse().find((x) => x.outgoing && !x.file && !x.system && !x.deleted);
    if (last) { e.preventDefault(); startEdit(last); }
  }
}, true);

// ── Çevrimdışı kişiye dosya ──
async function queueFiles(fp, paths) {
  const name = personName(fp);
  try {
    await call('chat_queue_files', { fingerprint: fp, name, paths });
    offlineNotice(fp, paths.length > 1 ? 'Dosyalarınız' : 'Dosyanız', true);
  } catch { /* toast gösterildi */ }
}

// Kapalı kişiye bir şey gönderilince uyarı: ne zaman gideceği açıkça söylenir. Aynı kişi için
// mesajlarda 10 dakikada bir gösterilir (her mesajda tekrar etmesin), dosyalarda her seferinde.
const offlineWarned = new Map();
function offlineNotice(fp, what, always = false) {
  const now = Date.now();
  if (!always && now - (offlineWarned.get(fp) || 0) < 600e3) return;
  offlineWarned.set(fp, now);
  toast(`${personName(fp)} şu an çevrimdışı. ${what} kişi Nearby'ı açınca kendiliğinden iletilecek (3 gün içinde).`, { type: 'offline', timeout: 6500 });
}

function onChatRemove({ fingerprint, id }) {
  const hist = state.history.get(fingerprint);
  if (hist) {
    const i = hist.findIndex((m) => m.id === id);
    if (i >= 0) hist.splice(i, 1);
  }
  if (state.openChat === fingerprint && chatOpen()) renderMessages();
}

// ───────────────────────────── Ekran görüntüsü: al, çiz, gönder ─────────────────────────────

let shotBusy = false;
async function startShot(target = null) {
  if (shotBusy || lockVisible()) return;
  shotBusy = true;
  // Uygulama içinden başlatıldıysa pencere görüntüde çıkmasın.
  if (T && document.hasFocus()) {
    try { await T.window.getCurrentWindow().minimize(); } catch { /* yok say */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  let buf;
  try {
    buf = await api.invoke('screen_clip');
  } catch (e) {
    if (!/İptal|alınmadı/.test(String(e))) toast(String(e), { type: 'error' });
    shotBusy = false;
    return;
  }
  shotBusy = false;
  openShotEditor(new Blob([buf], { type: 'image/png' }), target);
}

function shotTargets() {
  const out = [];
  const seen = new Set();
  for (const p of state.peers) {
    if (!p.fingerprint || seen.has(p.fingerprint) || isBlocked(p.fingerprint)) continue;
    seen.add(p.fingerprint);
    out.push({ key: p.fingerprint, label: p.name });
  }
  for (const c of state.chats.values()) {
    if (c.group && !c.left && !c.group.deleted) out.push({ key: c.fingerprint, label: `👥 ${c.name}` });
    else if (!c.group && !seen.has(c.fingerprint) && !isBlocked(c.fingerprint)) {
      seen.add(c.fingerprint);
      out.push({ key: c.fingerprint, label: `${c.name} (çevrimiçi olunca)` });
    }
  }
  return out;
}

function openShotEditor(blob, target) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.onerror = () => { URL.revokeObjectURL(url); toast('Görüntü açılamadı', { type: 'error' }); };
  img.onload = () => {
    const targets = shotTargets();
    const pre = target?.key || (chatOpen() ? state.openChat : '');
    const colors = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#ffffff', '#111827'];
    const tools = [['pen', '✏️', 'Kalem'], ['arrow', '➡️', 'Ok'], ['rect', '▭', 'Kutu'], ['mark', '🖍️', 'Vurgula'], ['text', 'T', 'Yazı']];
    const m = openModal('shot', `
      <div class="shot-head">
        <h3>Ekran görüntüsü</h3>
        <div class="shot-tools">
          ${tools.map(([k, i, t], n) => `<button class="tool${n === 1 ? ' on' : ''}" data-tool="${k}" title="${t}">${i}</button>`).join('')}
          <span class="tsep"></span>
          ${colors.map((c, n) => `<button class="color${n === 0 ? ' on' : ''}" data-color="${c}" style="--c:${c}" title="${c}"></button>`).join('')}
          <span class="tsep"></span>
          <button class="tool" data-undo title="Geri al (${K('Ctrl+Z')})">↶</button>
        </div>
      </div>
      <div class="shot-stage"><canvas id="shot-canvas"></canvas><input class="shot-text" id="shot-text" hidden placeholder="Yazı + Enter"></div>
      <div class="shot-foot">
        <label for="shot-to">Kime</label>
        <select class="input" id="shot-to">
          <option value="">— seçin —</option>
          ${targets.map((t) => `<option value="${esc(t.key)}" ${t.key === pre ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
        </select>
        <span class="spacer"></span>
        <button class="btn ghost" data-copyimg>Panoya kopyala</button>
        <button class="btn ghost" data-cancel>Vazgeç</button>
        <button class="btn" data-send>Gönder</button>
      </div>`, { onClose: () => URL.revokeObjectURL(url) });
    m.classList.add('shot-modal');
    const cv = m.querySelector('#shot-canvas');
    cv.width = img.naturalWidth;
    cv.height = img.naturalHeight;
    const ctx = cv.getContext('2d');
    const lw = Math.max(4, Math.round(Math.max(cv.width, cv.height) / 240));
    const shapes = [];
    let tool = 'arrow';
    let color = colors[0];
    let cur = null;
    const draw = (s) => {
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (s.type === 'pen' || s.type === 'mark') {
        if (s.type === 'mark') { ctx.globalAlpha = 0.35; ctx.lineWidth = lw * 6; }
        ctx.beginPath();
        s.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
      } else if (s.type === 'rect') {
        ctx.strokeRect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1));
      } else if (s.type === 'arrow') {
        const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
        const h = lw * 5;
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2 - Math.cos(a) * h * 0.6, s.y2 - Math.sin(a) * h * 0.6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(s.x2, s.y2);
        ctx.lineTo(s.x2 - h * Math.cos(a - 0.45), s.y2 - h * Math.sin(a - 0.45));
        ctx.lineTo(s.x2 - h * Math.cos(a + 0.45), s.y2 - h * Math.sin(a + 0.45));
        ctx.closePath();
        ctx.fill();
      } else if (s.type === 'text') {
        ctx.font = `600 ${lw * 7}px "Segoe UI", system-ui, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.lineWidth = lw * 1.2;
        ctx.strokeStyle = s.color === '#ffffff' ? '#000' : '#fff';
        ctx.strokeText(s.text, s.x, s.y);
        ctx.fillText(s.text, s.x, s.y);
      }
      ctx.restore();
    };
    const redraw = () => {
      ctx.drawImage(img, 0, 0);
      shapes.forEach(draw);
      if (cur) draw(cur);
    };
    redraw();
    const pt = (e) => {
      const r = cv.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * cv.width, ((e.clientY - r.top) / r.height) * cv.height];
    };
    const textBox = m.querySelector('#shot-text');
    const commitText = () => {
      const v = textBox.value.trim();
      if (v && textBox.dataset.x) shapes.push({ type: 'text', color, text: v, x: Number(textBox.dataset.x), y: Number(textBox.dataset.y) });
      textBox.hidden = true;
      textBox.value = '';
      redraw();
    };
    textBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitText(); }
      if (e.key === 'Escape') { e.stopPropagation(); textBox.hidden = true; textBox.value = ''; }
    });
    textBox.addEventListener('blur', commitText);
    cv.addEventListener('pointerdown', (e) => {
      const [x, y] = pt(e);
      if (tool === 'text') {
        const r = cv.getBoundingClientRect();
        const stage = m.querySelector('.shot-stage').getBoundingClientRect();
        textBox.style.left = `${e.clientX - stage.left}px`;
        textBox.style.top = `${e.clientY - stage.top}px`;
        textBox.style.color = color;
        textBox.dataset.x = String(x);
        textBox.dataset.y = String(y);
        textBox.hidden = false;
        setTimeout(() => textBox.focus(), 0);
        void r;
        return;
      }
      cv.setPointerCapture(e.pointerId);
      cur = tool === 'pen' || tool === 'mark' ? { type: tool, color: tool === 'mark' ? '#facc15' : color, pts: [[x, y]] } : { type: tool, color, x1: x, y1: y, x2: x, y2: y };
    });
    cv.addEventListener('pointermove', (e) => {
      if (!cur) return;
      const [x, y] = pt(e);
      if (cur.pts) cur.pts.push([x, y]);
      else { cur.x2 = x; cur.y2 = y; }
      redraw();
    });
    cv.addEventListener('pointerup', () => {
      if (!cur) return;
      const tiny = cur.pts ? cur.pts.length < 2 : Math.hypot(cur.x2 - cur.x1, cur.y2 - cur.y1) < 4;
      if (!tiny) shapes.push(cur);
      cur = null;
      redraw();
    });
    m.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-tool]');
      if (t) {
        tool = t.dataset.tool;
        m.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b === t));
        cv.style.cursor = tool === 'text' ? 'text' : 'crosshair';
        return;
      }
      const c = e.target.closest('[data-color]');
      if (c) {
        color = c.dataset.color;
        m.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b === c));
        return;
      }
      if (e.target.closest('[data-undo]')) { shapes.pop(); redraw(); return; }
      if (e.target.closest('[data-cancel]')) return closeModal();
      const out = () => new Promise((res) => cv.toBlob(res, 'image/png'));
      if (e.target.closest('[data-copyimg]')) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': await out() })]);
          toast('Panoya kopyalandı', { type: 'success', timeout: 2000 });
        } catch { toast('Panoya kopyalanamadı', { type: 'error' }); }
        return;
      }
      if (e.target.closest('[data-send]')) {
        const key = m.querySelector('#shot-to').value;
        if (!key) return toast('Önce kime gönderileceğini seçin', { type: 'error' });
        const btn = e.target.closest('[data-send]');
        btn.disabled = true;
        try {
          const bytes = new Uint8Array(await (await out()).arrayBuffer());
          await api.invokeRaw('send_png', bytes, { 'x-key': key, 'x-stamp': clipStamp() });
          closeModal();
          toast(`Ekran görüntüsü gönderiliyor → ${shotTargets().find((t) => t.key === key)?.label || ''}`, { type: 'success' });
        } catch (err) {
          btn.disabled = false;
          toast(String(err), { type: 'error' });
        }
      }
    });
    m.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); shapes.pop(); redraw(); }
    });
  };
  img.src = url;
}
$('#chat-shot').onclick = () => startShot({ key: state.openChat });

// ───────────────────────────── Hızlı gönderim paleti ─────────────────────────────
// Ctrl+Shift+Boşluk (her yerden) ya da uygulamada Ctrl+K: isim yaz, Enter → panodakini gönder.

function paletteItems(q) {
  const ql = q.toLocaleLowerCase('tr');
  const match = (s) => !ql || s.toLocaleLowerCase('tr').includes(ql);
  const lastAt = (key) => state.chats.get(key)?.last?.at || 0;
  const items = [];
  const seen = new Set();
  [...state.peers]
    .filter((p) => p.fingerprint && !isBlocked(p.fingerprint))
    .sort((a, b) => lastAt(b.fingerprint) - lastAt(a.fingerprint))
    .forEach((p) => {
      if (seen.has(p.fingerprint) || !match(p.name)) return;
      seen.add(p.fingerprint);
      items.push({ kind: 'peer', key: p.fingerprint, label: p.name, sub: p.status ? `${statusOf(p.status).icon} ${statusOf(p.status).label}` : 'çevrimiçi', peer: p });
    });
  [...state.chats.values()]
    .filter((c) => c.group && !c.left && !c.group.deleted && match(c.name))
    .sort((a, b) => lastAt(b.fingerprint) - lastAt(a.fingerprint))
    .forEach((c) => items.push({ kind: 'group', key: c.fingerprint, label: c.name, sub: `${c.group.members.length} kişilik grup` }));
  const actions = [
    { kind: 'action', id: 'shot', label: '📸 Ekran görüntüsü al, çiz, gönder', sub: K('Ctrl+Shift+PrtSc') },
    { kind: 'action', id: 'phone', label: '📱 Telefon bağla (QR)', sub: 'Telefondan bilgisayara, bilgisayardan telefona' },
    { kind: 'action', id: 'office', label: '🧊 3B görünümü aç', sub: 'Ağdaki herkes tek bir 3B odada' },
  ].filter((a) => match(a.label));
  return q ? [...items, ...actions] : [...actions, ...items];
}

function openPalette() {
  if (lockVisible() || modalKind === 'incoming' || modalKind === 'welcome') return;
  let sel = 0;
  let items = [];
  const m = openModal('palette', `
    <div class="palette">
      <input class="input pal-input" id="pal-q" placeholder="Kime gönderilsin? İsim yazın…" autocomplete="off" spellcheck="false" autofocus />
      <div class="pal-list" id="pal-list"></div>
      <div class="pal-foot"><b>Enter</b> panodakini gönder · <b>Shift+Enter</b> sohbeti aç · <b>Esc</b> kapat</div>
    </div>`);
  m.classList.add('palette-modal');
  const render = () => {
    items = paletteItems(m.querySelector('#pal-q').value.trim());
    sel = Math.min(sel, Math.max(0, items.length - 1));
    m.querySelector('#pal-list').innerHTML = items.length
      ? items.map((it, i) => `<button class="pal-item${i === sel ? ' on' : ''}" data-i="${i}">
          ${it.kind === 'action' ? '' : `<span class="avatar xs" style="background:${grad(it.key)}">${it.kind === 'group' ? ic.users : face(it.key, it.label)}</span>`}
          <span class="pal-main"><b>${esc(it.label)}</b><small>${esc(it.sub || '')}</small></span>
          ${it.kind === 'peer' ? '<kbd>Enter ↵</kbd>' : ''}</button>`).join('')
      : '<div class="pal-empty">Kimse bulunamadı</div>';
    m.querySelector('.pal-item.on')?.scrollIntoView({ block: 'nearest' });
  };
  const run = (it, openOnly) => {
    if (!it) return;
    closeModal();
    if (it.kind === 'action') {
      if (it.id === 'shot') return startShot(null);
      if (it.id === 'phone') return openPhone();
      if (it.id === 'office') return openOffice();
    }
    if (it.kind === 'group' || openOnly) {
      if (officeOpen()) closeOffice();
      return openChat(it.key, it.label);
    }
    sendClipboard([it.peer.id]);
  };
  m.querySelector('#pal-q').addEventListener('input', () => { sel = 0; render(); });
  m.querySelector('#pal-q').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = items.length ? (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length : 0;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(items[sel], e.shiftKey);
    }
  });
  m.querySelector('#pal-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (b) run(items[Number(b.dataset.i)], e.shiftKey);
  });
  render();
}

// ───────────────────────────── Telefon ─────────────────────────────

state.phoneRecv = [];
async function openPhone() {
  if (lockVisible()) return;
  // Pencere zaten açıksa yeniden açma: eski pencerenin kapanışı oturumu durdurur, telefon kopar.
  if (modalKind === 'phone') return;
  let info;
  try {
    info = await call('phone_start');
  } catch { return; }
  const m = openModal('phone', `
    <h3>📱 Telefonla dosya alışverişi</h3>
    <div class="phone-grid">
      <div class="qr"><img alt="QR kod" draggable="false" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(info.svg)}"></div>
      <div class="phone-side">
        <ol class="phone-steps">
          <li>Telefon bu bilgisayarla <b>aynı Wi-Fi</b>'a bağlı olsun.</li>
          <li>Telefonun kamerasıyla QR kodu okutun.</li>
          <li>Açılan sayfadan fotoğraf, video ya da dosya seçin. Uygulama kurmaya gerek yok.</li>
        </ol>
        <div class="phone-url"><code>${esc(info.url)}</code><button class="icon-btn sm" data-copyurl title="Adresi kopyala">${ic.copy}</button></div>
        <div class="phone-state" id="phone-state">Telefon bekleniyor…</div>
      </div>
    </div>
    <div class="phone-sec">
      <div class="ps-head"><b>Telefondan gelenler</b></div>
      <div class="phone-list" id="phone-recv"></div>
    </div>
    <div class="phone-sec">
      <div class="ps-head"><b>Telefona gönder</b><button class="btn soft small" data-offer>${ic.file}Dosya seç</button></div>
      <div class="phone-list" id="phone-offered"></div>
    </div>
    <div class="foot"><span class="muted small">Bağlantı yerel ağda kalır, internete çıkmaz. Pencere kapanınca adres geçersiz olur.</span><span class="spacer"></span><button class="btn" data-close>Kapat</button></div>`, {
    onClose: () => api.invoke('phone_stop').catch(() => {}),
  });
  m.classList.add('phone-modal');
  renderPhoneLists(info.offered || []);
  m.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) return closeModal();
    if (e.target.closest('[data-copyurl]')) {
      try { await navigator.clipboard.writeText(info.url); toast('Adres kopyalandı', { type: 'success', timeout: 2000 }); } catch { /* yok say */ }
      return;
    }
    if (e.target.closest('[data-offer]')) {
      const picked = await api.pick({ multiple: true, directory: false, title: 'Telefona gönderilecek dosyalar' }).catch(() => null);
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (!paths.length) return;
      try {
        const r = await call('phone_offer', { paths });
        renderPhoneLists(r.offered);
        toast('Dosyalar telefonda "Bilgisayardan al" bölümünde görünüyor', { type: 'success' });
      } catch { /* toast gösterildi */ }
      return;
    }
    const un = e.target.closest('[data-unoffer]');
    if (un) renderPhoneLists((await call('phone_unoffer', { index: Number(un.dataset.unoffer) })).offered);
    const rv = e.target.closest('[data-reveal]');
    if (rv) call('reveal_path', { path: rv.dataset.reveal }).catch(() => {});
    const ct = e.target.closest('[data-copytext]');
    if (ct) {
      const item = state.phoneRecv[Number(ct.dataset.copytext)];
      if (item?.text) navigator.clipboard.writeText(item.text).then(() => toast('Panoya kopyalandı', { type: 'success', timeout: 2000 })).catch(() => {});
    }
  });
}
function renderPhoneLists(offered) {
  const recv = $('#phone-recv');
  if (!recv) return;
  recv.innerHTML = state.phoneRecv.length
    ? state.phoneRecv.map((f, i) => f.kind === 'text'
      ? `<div class="pl-row text"><span class="pl-ic">${ic.clip}</span><span class="pl-name" title="${esc(f.text)}">${esc(f.text)}</span>
          <button class="icon-btn sm" data-copytext="${i}" title="Panoya kopyala">${ic.copy}</button></div>`
      : `<div class="pl-row"><span class="pl-ic">${ic.file}</span><span class="pl-name">${esc(f.name)}</span><span class="pl-size">${fmtBytes(f.size)}</span>
          <button class="icon-btn sm" data-reveal="${esc(f.path)}" title="Klasörde göster">${ic.reveal}</button></div>`).join('')
    : '<div class="pl-empty">Henüz bir şey gelmedi. Telefondan gönderilen yazılar panoya kopyalanır, dosyalar İndirilenler\\Nearby\\Telefon klasörüne kaydedilir.</div>';
  if (offered) {
    $('#phone-offered').innerHTML = offered.length
      ? offered.map((f) => `<div class="pl-row"><span class="pl-ic">${ic.file}</span><span class="pl-name">${esc(f.name)}</span><span class="pl-size">${fmtBytes(f.size)}</span>
          <button class="icon-btn sm" data-unoffer="${f.i}" title="Listeden çıkar">${ic.x}</button></div>`).join('')
      : '<div class="pl-empty">Telefona göndermek istediğiniz dosyaları seçin; telefonda "İndir" ile alınır.</div>';
  }
}
function onPhone(p) {
  if (p.kind === 'received') {
    state.phoneRecv.unshift({ name: p.name, size: p.size, path: p.path });
    state.phoneRecv = state.phoneRecv.slice(0, 50);
    renderPhoneLists();
    toast(`📱 Telefondan geldi: ${p.name}`, { type: 'success', action: 'Göster', timeout: 7000, onAction: () => call('reveal_path', { path: p.path }) });
  } else if (p.kind === 'text') {
    // Metin zaten arka uçta panoya kopyalandı; burada göster ve yeniden kopyalama sun.
    state.phoneRecv.unshift({ kind: 'text', text: p.text, at: Date.now() });
    state.phoneRecv = state.phoneRecv.slice(0, 50);
    renderPhoneLists();
    toast('📱 Telefondan metin geldi · panoya kopyalandı', { type: 'success', action: 'Kopyala', timeout: 7000, onAction: () => navigator.clipboard.writeText(p.text).catch(() => {}) });
  } else if (p.kind === 'connected') {
    const st = $('#phone-state');
    if (st) { st.textContent = '✓ Telefon bağlandı'; st.classList.add('ok'); }
  } else if (p.kind === 'downloaded') {
    toast(`📱 Telefona indirildi: ${p.name}`, { type: 'success', timeout: 3000 });
  } else if (p.kind === 'closed' && modalKind === 'phone') {
    const st = $('#phone-state');
    if (st) { st.textContent = 'Bağlantı süresi doldu, pencereyi kapatıp yeniden açın'; st.classList.remove('ok'); }
  }
}
$('#btn-phone').onclick = openPhone;

// ───────────────────────────── Ekran paylaşımı ─────────────────────────────

const screenState = { offers: new Map(), watching: null, url: null, actual: false };

// Üst çubuktaki "Ekranı paylaş": kişiler seçilir, hepsi aynı anda izleyebilir. Paylaşım
// sürerken yeniden açılırsa yeni kişiler aynı paylaşıma eklenir.
function showScreenShare() {
  const sharing = document.body.classList.contains('sharing');
  const list = state.peers.filter((p) => !p.blocked && p.fingerprint)
    .sort((a, b) => (interactScore(b.fingerprint) - interactScore(a.fingerprint)) || a.name.localeCompare(b.name, LOCALE));
  const selected = new Set();
  const m = openModal('screen-share', `
    <div class="modal-icon">${ic.screen}</div>
    <h3>${sharing ? 'Paylaşıma kişi ekle' : 'Ekranınızı paylaşın'}</h3>
    <p class="lead">Seçtiğiniz kişilere "İzle" daveti gider. Birden fazla kişi aynı anda izleyebilir; ekran yalnızca izleyen varken yakalanır ve şifreli gider.</p>
    <div class="label-row"><label class="small muted">Çevrimiçi kişiler</label>${list.length > 1 ? '<button class="link-btn" id="ss-all">Tümünü seç</button>' : ''}</div>
    <div class="recips" id="ss-people"></div>
    <div class="foot">
      ${sharing ? '<button class="btn ghost danger-text" id="ss-stop">Paylaşımı durdur</button><span class="spacer"></span>' : ''}
      <button class="btn ghost" data-close>Vazgeç</button>
      <button class="btn" id="ss-go" disabled>${sharing ? 'Davet et' : 'Paylaşımı başlat'}</button>
    </div>`);
  const render = () => {
    m.querySelector('#ss-people').innerHTML = list.length
      ? list.map((p) => personRow({ fingerprint: p.fingerprint, name: p.name, online: true }, selected.has(p.fingerprint))).join('')
      : '<div class="muted small pad">Şu an çevrimiçi kimse yok. Ekran paylaşımı için izleyecek kişinin Nearby\'ı açık olmalı.</div>';
    const go = m.querySelector('#ss-go');
    go.disabled = !selected.size;
    go.textContent = `${sharing ? 'Davet et' : 'Paylaşımı başlat'}${selected.size ? ` (${selected.size} kişi)` : ''}`;
    const all = m.querySelector('#ss-all');
    if (all) all.textContent = selected.size === list.length ? 'Seçimi kaldır' : 'Tümünü seç';
  };
  render();
  m.querySelector('#ss-people').addEventListener('change', (e) => {
    const fp = e.target.closest('.recip')?.dataset.fp;
    if (!fp) return;
    e.target.checked ? selected.add(fp) : selected.delete(fp);
    render();
  });
  m.querySelector('#ss-all')?.addEventListener('click', () => {
    if (selected.size === list.length) selected.clear();
    else list.forEach((p) => selected.add(p.fingerprint));
    render();
  });
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#ss-stop')?.addEventListener('click', () => { closeModal(); api.invoke('screen_share_stop').catch(() => {}); });
  m.querySelector('#ss-go').onclick = async () => {
    const fps = [...selected];
    try {
      await call('screen_share_with', { fingerprints: fps });
      closeModal();
      toast(`${fps.length} kişiye davet gitti; "İzle" deyince ekranınızı görürler`, { type: 'success', timeout: 6000 });
    } catch { /* toast gösterildi */ }
  };
}
$('#btn-screen').onclick = showScreenShare;
$('#share-bar-add')?.addEventListener('click', showScreenShare);
$('#share-bar-stop').onclick = () => api.invoke('screen_share_stop').catch(() => {});

function onScreenSharing(p) {
  document.body.classList.toggle('sharing', !!p.active);
  $('#share-bar').hidden = !p.active;
  if (!p.active) return;
  $('#share-bar-text').textContent = p.viewers?.length
    ? `Ekranınız paylaşılıyor · İzleyen: ${p.viewers.join(', ')}`
    : `Ekranınız paylaşılıyor · ${p.invited} kişi davet edildi, izlemeleri bekleniyor`;
}

function onScreenOffer({ session, fingerprint, name }) {
  screenState.offers.set(session, { fingerprint, name });
  if (screenState.watching) return;
  toast(`🖥️ ${name} ekranını paylaşıyor`, { action: 'İzle', timeout: 30000, onAction: () => watchScreen(session) });
}
function onScreenEnd({ session }) {
  const offer = screenState.offers.get(session);
  screenState.offers.delete(session);
  if (screenState.watching?.session === session) {
    closeScreenViewer(false);
    toast(`${offer?.name || 'Paylaşan'} ekran paylaşımını bitirdi`);
  }
}

function showFrame(buf) {
  const url = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
  const prev = screenState.url;
  screenState.url = url;
  const img = $('#sv-img');
  img.src = url;
  $('#sv-wait').hidden = true;
  if (prev) setTimeout(() => URL.revokeObjectURL(prev), 500);
}

async function watchScreen(session) {
  const offer = screenState.offers.get(session);
  if (!offer) return toast('Bu paylaşım artık yok', { type: 'error' });
  if (screenState.watching) closeScreenViewer();
  if (modalKind && modalKind !== 'incoming') closeModal();
  screenState.watching = { session, name: offer.name };
  $('#sv-title').textContent = `${offer.name} ekranı`;
  $('#sv-info').textContent = '';
  $('#sv-wait').hidden = false;
  $('#sv-wait').textContent = 'Bağlanılıyor…';
  $('#sv-img').removeAttribute('src');
  $('#screen-viewer').hidden = false;
  document.body.classList.add('screen-open');
  inkEnable(false);
  if (!T) return previewScreen(session);
  const ch = new T.core.Channel();
  ch.onmessage = (msg) => {
    if (screenState.watching?.session !== session) return;
    if (msg instanceof ArrayBuffer) showFrame(msg);
    else if (msg && msg.width) {
      $('#sv-info').textContent = `${msg.width} × ${msg.height}`;
      inkEnable(!!msg.ink);
    }
  };
  try {
    await api.invoke('screen_watch', { session, onFrame: ch });
    if (screenState.watching?.session === session) {
      closeScreenViewer(false);
      toast(`${offer.name} ekran paylaşımını bitirdi`);
    }
  } catch (e) {
    if (screenState.watching?.session === session) {
      closeScreenViewer(false);
      toast(String(e), { type: 'error' });
    }
  }
}

function closeScreenViewer(stop = true) {
  const w = screenState.watching;
  screenState.watching = null;
  if (w && stop) api.invoke('screen_watch_stop', { session: w.session }).catch(() => {});
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  setInk(false);
  ink.strokes = [];
  $('#screen-viewer').hidden = true;
  document.body.classList.remove('screen-open');
  if (screenState.url) URL.revokeObjectURL(screenState.url);
  screenState.url = null;
  $('#sv-img').removeAttribute('src');
}
$('#sv-close').onclick = () => closeScreenViewer();
$('#sv-full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('#screen-viewer').requestFullscreen()).catch?.(() => {});
$('#sv-fit').onclick = () => {
  screenState.actual = !screenState.actual;
  $('#sv-stage').classList.toggle('actual', screenState.actual);
  $('#sv-fit').textContent = screenState.actual ? 'Sığdır' : 'Gerçek boyut';
};
$('#sv-img').addEventListener('dblclick', () => $('#sv-full').click());

// ───────────── Ekrana çizim (izleyici tarafı) ─────────────
// Kalem açıkken görüntünün üstüne çizilir; noktalar ekran oranıyla (0–10000) paylaşana gider ve
// onun ekranında birkaç saniye görünüp solar. Burada da aynı çizgi yerel olarak çizilir.
const INK_COLORS = ['#ff3b5c', '#ffcc00', '#22c55e', '#3b82f6', '#ffffff', '#a855f7'];
const INK_HOLD = 3000;
const INK_FADE = 800;
const ink = { avail: false, on: false, color: 0, next: 1, cur: null, pend: [], timer: 0, strokes: [], raf: 0 };

$('#sv-colors').innerHTML = INK_COLORS.map((c, i) =>
  `<button role="radio" data-c="${i}" style="--c:${c}" title="Renk ${i + 1}" ${i === 0 ? 'class="on" aria-checked="true"' : 'aria-checked="false"'}></button>`).join('');

function inkEnable(avail) {
  ink.avail = avail;
  $('#sv-ink').hidden = !avail;
  if (!avail) setInk(false);
}
function setInk(on) {
  ink.on = on && ink.avail;
  $('#sv-pen').classList.toggle('on', ink.on);
  $('#sv-stage').classList.toggle('inking', ink.on);
  if (ink.on) placeInkCanvas();
}
/** Tuvali görüntünün tam üstüne yerleştirir. */
function placeInkCanvas() {
  const img = $('#sv-img');
  const stage = $('#sv-stage');
  const c = $('#sv-ink-canvas');
  const r = img.getBoundingClientRect();
  const sr = stage.getBoundingClientRect();
  if (!r.width) return;
  const d = window.devicePixelRatio || 1;
  Object.assign(c.style, { left: `${r.left - sr.left + stage.scrollLeft}px`, top: `${r.top - sr.top + stage.scrollTop}px`, width: `${r.width}px`, height: `${r.height}px` });
  if (c.width !== Math.round(r.width * d) || c.height !== Math.round(r.height * d)) {
    c.width = Math.round(r.width * d);
    c.height = Math.round(r.height * d);
  }
  inkKick();
}
function inkDraw() {
  ink.raf = 0;
  const c = $('#sv-ink-canvas');
  const x = c.getContext('2d');
  const now = performance.now();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, c.width, c.height);
  ink.strokes = ink.strokes.filter((s) => s === ink.cur || now - s.at < INK_HOLD + INK_FADE);
  for (const s of ink.strokes) {
    const age = s === ink.cur ? 0 : now - s.at;
    x.globalAlpha = age < INK_HOLD ? 1 : 1 - (age - INK_HOLD) / INK_FADE;
    x.strokeStyle = INK_COLORS[s.color];
    x.lineWidth = 4 * (window.devicePixelRatio || 1);
    x.lineCap = 'round';
    x.lineJoin = 'round';
    x.beginPath();
    s.pts.forEach(([px, py], i) => {
      const X = (px / 10000) * c.width;
      const Y = (py / 10000) * c.height;
      if (i === 0) x.moveTo(X, Y); else x.lineTo(X, Y);
    });
    if (s.pts.length === 1) x.lineTo((s.pts[0][0] / 10000) * c.width + 0.1, (s.pts[0][1] / 10000) * c.height);
    x.stroke();
  }
  x.globalAlpha = 1;
  if (ink.strokes.length) inkKick();
}
function inkKick() { if (!ink.raf) ink.raf = requestAnimationFrame(inkDraw); }

function inkSend(extra = {}) {
  const w = screenState.watching;
  if (!w || !ink.cur) return;
  const points = ink.pend.splice(0);
  if (!points.length && !extra.end) return;
  api.invoke('screen_ink', { session: w.session, stroke: ink.cur.id, color: ink.cur.color, points, end: !!extra.end, clear: false }).catch(() => {});
}
function inkPoint(e) {
  const r = $('#sv-ink-canvas').getBoundingClientRect();
  const px = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 10000);
  const py = Math.round(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * 10000);
  return [px, py];
}
const inkCanvas = $('#sv-ink-canvas');
inkCanvas.addEventListener('pointerdown', (e) => {
  if (!ink.on || e.button !== 0) return;
  e.preventDefault();
  inkCanvas.setPointerCapture(e.pointerId);
  const p = inkPoint(e);
  ink.cur = { id: ink.next++, color: ink.color, pts: [p], at: performance.now() };
  ink.strokes.push(ink.cur);
  ink.pend = [p];
  clearInterval(ink.timer);
  ink.timer = setInterval(() => inkSend(), 50);
  inkKick();
});
inkCanvas.addEventListener('pointermove', (e) => {
  if (!ink.cur) return;
  const p = inkPoint(e);
  const last = ink.cur.pts[ink.cur.pts.length - 1];
  if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 12) return;
  ink.cur.pts.push(p);
  ink.pend.push(p);
  ink.cur.at = performance.now();
  inkKick();
});
const inkUp = () => {
  if (!ink.cur) return;
  clearInterval(ink.timer);
  inkSend({ end: true });
  ink.cur.at = performance.now();
  ink.cur = null;
  inkKick();
};
inkCanvas.addEventListener('pointerup', inkUp);
inkCanvas.addEventListener('pointercancel', inkUp);
$('#sv-pen').onclick = () => setInk(!ink.on);
$('#sv-colors').addEventListener('click', (e) => {
  const b = e.target.closest('[data-c]');
  if (!b) return;
  ink.color = Number(b.dataset.c);
  $('#sv-colors').querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
  setInk(true);
});
$('#sv-ink-clear').onclick = () => {
  const w = screenState.watching;
  ink.strokes = [];
  inkKick();
  if (w) api.invoke('screen_ink', { session: w.session, stroke: 0, color: 0, points: [], end: true, clear: true }).catch(() => {});
};
$('#sv-img').addEventListener('load', () => { if (ink.on) placeInkCanvas(); });
window.addEventListener('resize', () => { if (ink.on) placeInkCanvas(); });

// ───────────────────────────── Kısayollar ─────────────────────────────

document.addEventListener('keydown', (e) => {
  if (lockVisible()) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'k' && !modalKind) { e.preventDefault(); openPalette(); }
  if ((e.ctrlKey || e.metaKey) && k === 'f' && chatOpen() && !modalKind) { e.preventDefault(); openSearch(); }
  if (k === 'f' && !e.ctrlKey && !$('#screen-viewer').hidden && !e.target.closest('input, textarea')) $('#sv-full').click();
  if (k === 'd' && !e.ctrlKey && !$('#screen-viewer').hidden && ink.avail && !e.target.closest('input, textarea')) setInk(!ink.on);
});

// Sohbet başlığındaki "Diğer" menüsü
$('#chat-more').onclick = (e) => {
  e.stopPropagation();
  $('#chat-more-menu').hidden = !$('#chat-more-menu').hidden;
};
$('#chat-more-menu').addEventListener('click', () => { $('#chat-more-menu').hidden = true; });
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('.chat-more')) $('#chat-more-menu').hidden = true;
});

// ───────────────────────────── 3B görünüm ─────────────────────────────
// Masanın 3B görünümü (office.js). Three.js yalnızca ekran ilk açıldığında yüklenir.
// Herkes 3B görünümden kendi koltuğunu seçer; seçim keşif duyurusuyla diğer cihazlara gider.

const OFFICE_KNOWN_KEY = 'ff.office.known';
const officeState = {
  mod: null,
  loading: null,
  failed: false,
  seen: new Set(),     // 3B görünümde uçurulan mesajlar (aynı mesajın durum güncellemeleri tekrar uçmasın)
  feed: [],            // son olaylar: { icon, html, at }
  known: (() => { try { return JSON.parse(localStorage.getItem(OFFICE_KNOWN_KEY) || '{}') || {}; } catch { return {}; } })(),
  askedSeat: false,
};
const officeOpen = () => !$('#office-screen').hidden;

function saveOfficeKnown() {
  try { localStorage.setItem(OFFICE_KNOWN_KEY, JSON.stringify(officeState.known)); } catch { /* önemli değil */ }
}

function officeName(fp) {
  if (fp === myFp()) return 'Siz';
  const p = peerByFp(fp);
  if (p) return p.name;
  if (state.chats.get(fp)?.name) return state.chats.get(fp).name;
  if (officeState.known[fp]) return officeState.known[fp].name;
  for (const c of state.chats.values()) {
    const m = c.group?.members?.find((x) => x.fingerprint === fp);
    if (m) return m.name;
  }
  return 'Biri';
}

/** Masadakiler: ben, çevrimiçi cihazlar ve koltuğu bilinen çevrimdışı kişiler. */
function officePeople() {
  const me = myFp();
  const list = [];
  if (me && state.settings) list.push({ fp: me, name: state.settings.deviceName, seat: state.settings.seat || 0, online: true, me: true, status: myStatus() });
  const online = new Set([me]);
  const now = Date.now();
  let dirty = false;
  for (const p of state.peers) {
    if (!p.fingerprint || online.has(p.fingerprint)) continue;
    online.add(p.fingerprint);
    const seat = p.seat || 0;
    list.push({ fp: p.fingerprint, name: p.name, seat, online: true, me: false, status: p.status || '' });
    // Çevrimdışı olunca da yeri boş görünsün diye koltuğu hatırlanır.
    const k = officeState.known[p.fingerprint];
    if (seat && (!k || k.seat !== seat || k.name !== p.name || now - k.at > 3600e3)) {
      officeState.known[p.fingerprint] = { name: p.name, seat, at: now };
      dirty = true;
    } else if (!seat && k) {
      delete officeState.known[p.fingerprint];
      dirty = true;
    }
  }
  for (const [fp, k] of Object.entries(officeState.known)) {
    if (online.has(fp)) continue;
    if (now - k.at > 30 * 86400e3) { delete officeState.known[fp]; dirty = true; continue; }
    list.push({ fp, name: k.name, seat: k.seat, online: false, me: false });
  }
  if (dirty) saveOfficeKnown();
  return list.map((p) => ({ ...p, faceHtml: face(p.fp, p.name), faceBg: grad(p.fp) }));
}

function officeSyncPeople() {
  const list = officePeople();
  if (!officeState.mod) return;
  const { overflow } = officeState.mod.setPeople(list);
  const online = list.filter((p) => p.online).length;
  $('#office-sub').textContent = `${online} kişi çevrimiçi${overflow.length ? ` · odada yer yok: ${overflow.map((p) => p.name).join(', ')}` : ''}`;
  const seat = state.settings?.seat;
  $('#office-seat').lastChild.textContent = seat ? (officeState.mod?.seatName?.(seat) || `Koltuk ${seat}`) : 'Koltuğumu seç';
}

function officeTransfers() {
  // 3B görünüm kapalıyken sahneye bir şey eklenmez (açılınca baştan eşitlenir).
  if (!officeState.mod || !officeOpen()) return;
  const me = myFp();
  const list = [];
  for (const t of state.transfers.values()) {
    const fp = state.peers.find((p) => p.id === t.peerId)?.fingerprint;
    if (!fp) continue;
    const send = t.direction === 'send';
    list.push({ id: t.id, from: send ? me : fp, to: send ? fp : me, status: t.status, done: t.done, total: t.total, speed: t.speed, title: t.title, files: t.fileCount });
  }
  officeState.mod.syncTransfers(list);
}

function officeOnTransfer(prev, t) {
  officeTransfers();
  if (prev?.status === t.status) return;
  const fp = state.peers.find((p) => p.id === t.peerId)?.fingerprint;
  const who = (f) => `<b>${esc(f ? officeName(f) : t.peerName)}</b>`;
  const send = t.direction === 'send';
  const pair = send ? `${who(myFp())} → ${who(fp)}` : `${who(fp)} → ${who(myFp())}`;
  const title = esc(t.title.length > 28 ? `${t.title.slice(0, 27)}…` : t.title);
  if (!prev && ['waiting', 'active'].includes(t.status)) officeFeed('📎', `${pair} · ${title}`);
  else if (t.status === 'done') officeFeed('✅', `${pair} · ${title} ${send ? 'gönderildi' : 'alındı'}`);
  else if (t.status === 'declined') officeFeed('✖️', `${pair} · ${title} reddedildi`);
  else if (t.status === 'failed') officeFeed('⚠️', `${pair} · ${title} başarısız`);
}

function officeOnChat(key, incoming, m) {
  if (!m || m.system || m.file) return;
  const id = `${key}|${m.id}`;
  if (officeState.seen.has(id)) return;
  if (officeState.seen.size > 3000) officeState.seen.clear();
  officeState.seen.add(id);
  // Uzun süre sonra toplu gelen eski mesajlar (çevrimdışı kuyruğu) uçurulmaz.
  if (Math.abs(Date.now() - (m.at || 0)) > 120e3) return;
  const me = myFp();
  const group = groupOf(key);
  const members = group ? group.members.map((x) => x.fingerprint) : [];
  const from = incoming ? (group ? m.sender : key) : me;
  if (!from) return;
  const to = group ? members.filter((f) => f !== from) : [incoming ? me : key];
  if (!to.length) return;
  const gname = state.chats.get(key)?.name || group?.name || 'grup';
  officeFeed('💬', group
    ? `<b>${esc(officeName(from))}</b> → ${esc(gname)}`
    : `<b>${esc(officeName(from))}</b> → <b>${esc(officeName(to[0]))}</b>`);
  if (officeOpen()) officeState.mod?.message(from, to, group ? gname : 'Mesaj');
}

function officeFeed(icon, html) {
  officeState.feed.push({ icon, html, at: Date.now() });
  if (officeState.feed.length > 5) officeState.feed.shift();
  if (officeOpen()) renderOfficeFeed();
}

function renderOfficeFeed() {
  const now = Date.now();
  $('#office-feed').innerHTML = officeState.feed
    .filter((f) => now - f.at < 10 * 60e3)
    .map((f) => `<div class="fe${now - f.at > 20e3 ? ' old' : ''}"><span class="fe-ic">${f.icon}</span><span>${f.html}</span><time>${fmtTime(f.at)}</time></div>`)
    .join('');
}

function setOfficePick(on) {
  officeState.mod?.setPickMode(on);
  $('#office-pick').hidden = !on;
  $('#office-unseat').hidden = !state.settings?.seat;
}

async function officePickSeat(n) {
  const s = await call('update_settings', { seat: n }).catch(() => null);
  if (!s) return;
  state.settings = s;
  setOfficePick(false);
  officeSyncPeople();
  const where = n ? (officeState.mod?.seatName?.(n) || `Koltuk ${n}`) : '';
  toast(n ? `${where} artık sizin yeriniz. Diğer bilgisayarlarda da burada görüneceksiniz.` : 'Koltuktan kalktınız', { type: 'success' });
}

// ── Koltuk isteği: dolu bir koltuğa tıklanınca orada oturandan koltuğu iste.
const seatName = (n) => officeState.mod?.seatName?.(n) || `Koltuk ${n}`;

async function requestSeat(fp, n, name) {
  try {
    await call('seat_request', { fingerprint: fp, seat: n });
    toast(`${name || officeName(fp)} kişisine “${seatName(n)}” koltuğu için istek gönderildi`, { type: 'success', timeout: 4000 });
  } catch { /* toast gösterildi */ }
}

// Birinden bize koltuk isteği geldi: onay/ret. Kabul edersek kalkarız, o oturur.
async function onSeatRequest({ fingerprint, name, seat }) {
  const ok = await confirmDialog(
    'Koltuk isteği',
    `${esc(name)}, oturduğunuz “${esc(seatName(seat))}” koltuğunu istiyor. Kalkıp başka bir koltuğa geçelim mi?`,
    'Koltuğu bırak',
  );
  try {
    await call('seat_reply', { fingerprint, seat, ok });
  } catch { /* yok say */ }
  if (ok) {
    // Koltuğu bırak: 0 (kendiliğinden başka boş koltuğa oturursun); istek sahibi oraya geçer.
    await officePickSeat(0);
    toast(`“${seatName(seat)}” koltuğunu ${esc(name)} kişisine bıraktınız`, { timeout: 4000 });
  }
}

function onSeatReply({ name, seat, ok }) {
  if (ok) {
    officePickSeat(seat);
    toast(`${esc(name)} kabul etti · “${seatName(seat)}” artık sizin`, { type: 'success', timeout: 4000 });
  } else {
    toast(`${esc(name)} koltuğunu bırakmak istemedi`, { timeout: 4000 });
  }
}

async function openOffice() {
  closeEmoji();
  closeViewer();
  $('#office-screen').hidden = false;
  document.body.classList.add('office-open');
  renderOfficeFeed();
  if (!officeState.mod && !officeState.failed) {
    try {
      officeState.loading ||= import('./office.js');
      const { createOffice } = await officeState.loading;
      officeState.mod ||= createOffice($('#office-stage'), {
        onPerson: (fp) => { closeOffice(); openChat(fp, officeName(fp)); },
        onSeat: (n) => officePickSeat(n),
        onSeatRequest: (fp, n, name) => requestSeat(fp, n, name),
      });
    } catch (e) {
      officeState.failed = true;
      const err = $('#office-error');
      err.hidden = false;
      err.innerHTML = `<h3>3B görünüm açılamadı</h3><p>Bu bilgisayarın ekran kartı sürücüsü WebGL'i desteklemiyor olabilir.</p><p class="small">${esc(e?.message || e)}</p>`;
    }
  }
  if (!officeState.mod || !officeOpen()) return;
  officeSyncPeople();
  officeTransfers();
  officeState.mod.start();
  if (!state.settings?.seat && !officeState.askedSeat) {
    officeState.askedSeat = true;
    toast('Odada nerede oturduğunuzu seçin, herkes sizi orada görsün', { action: 'Koltuk seç', timeout: 9000, onAction: () => setOfficePick(true) });
  }
}

function closeOffice() {
  setOfficePick(false);
  $('#office-screen').hidden = true;
  document.body.classList.remove('office-open');
  officeState.mod?.stop();
}

$('#btn-office').onclick = () => (officeOpen() ? closeOffice() : openOffice());
$('#office-close').onclick = closeOffice;
$('#office-home').onclick = () => officeState.mod?.resetCamera();
$('#office-seat').onclick = () => setOfficePick(!officeState.mod?.pickMode);
$('#office-pick-done').onclick = () => setOfficePick(false);
$('#office-unseat').onclick = () => officePickSeat(0);
setInterval(() => { if (officeOpen()) renderOfficeFeed(); }, 10e3);

// ───────────────────────────── Sürükle-bırak ─────────────────────────────

function peerIdAt(pos) {
  if (!pos) return null;
  const r = window.devicePixelRatio || 1;
  if (officeOpen() && officeState.mod) {
    const fp = officeState.mod.fpAt(pos.x / r, pos.y / r);
    return (fp && peerByFp(fp)?.id) || null;
  }
  const el = document.elementFromPoint(pos.x / r, pos.y / r);
  return el?.closest('.peer')?.dataset.id || null;
}

// Bırakma noktasındaki kapalı kişinin kartı (dosyalar kişi açılınca gönderilir).
function offlineFpAt(pos) {
  if (!pos || officeOpen()) return null;
  const r = window.devicePixelRatio || 1;
  return document.elementFromPoint(pos.x / r, pos.y / r)?.closest('.peer.offline')?.dataset.fp || null;
}

function updateDragTarget(pos) {
  const id = peerIdAt(pos);
  const offFp = id ? null : offlineFpAt(pos);
  officeState.mod?.setDropTarget(state.peers.find((p) => p.id === id)?.fingerprint);
  document.querySelectorAll('.peer.drop-target').forEach((el) => (el.dataset.id !== id || !id) && el.dataset.fp !== offFp && el.classList.remove('drop-target'));
  const msg = $('#drop-msg');
  if (offFp) {
    document.querySelector(`.peer[data-fp="${CSS.escape(offFp)}"]`)?.classList.add('drop-target');
    msg.textContent = `Bırak → ${personName(offFp)} · çevrimdışı, açılınca gönderilecek`;
  } else if (id) {
    document.querySelector(`.peer[data-id="${CSS.escape(id)}"]`)?.classList.add('drop-target');
    msg.textContent = `Bırak → ${state.peers.find((p) => p.id === id)?.name ?? ''}`;
  } else if (state.peers.length === 0) {
    msg.textContent = 'Ağda henüz cihaz yok';
  } else if (state.peers.length === 1) {
    msg.textContent = `Bırakınca ${state.peers[0].name} cihazına gönderilecek`;
  } else {
    msg.textContent = 'Bir cihazın üzerine bırakın ya da boş alana bırakıp birden fazla kişi seçin';
  }
}

// Bırakma noktası açık sohbet panelinin üzerinde mi?
function chatDropAt(pos) {
  if (!pos || !chatOpen() || $('#chat-attach').disabled) return false;
  const r = window.devicePixelRatio || 1;
  const el = document.elementFromPoint(pos.x / r, pos.y / r);
  return !!el?.closest('#chat-view');
}

function endDrag() {
  markShareDrop(null);
  officeState.mod?.setDropTarget(null);
  document.body.classList.remove('dragging');
  document.querySelectorAll('.peer.drop-target').forEach((el) => el.classList.remove('drop-target'));
}

// Bırakma noktası açık ortak klasör panelinin üzerinde mi?
function shareDropAt(pos) {
  if (!pos || !shareOpen()) return false;
  const r = window.devicePixelRatio || 1;
  return !!document.elementFromPoint(pos.x / r, pos.y / r)?.closest('#share-view');
}

// Ortak klasörde bırakma hedefi: üzerine gelinen klasör satırı, yoksa seçili klasör.
function shareDropFolder(pos) {
  const r = window.devicePixelRatio || 1;
  const row = pos && document.elementFromPoint(pos.x / r, pos.y / r)?.closest('#share-files .tnode');
  if (row) return row.dataset.kind === 'dir' ? row.dataset.rel : (row.dataset.rel.includes('/') ? row.dataset.rel.slice(0, row.dataset.rel.lastIndexOf('/')) : '');
  return shareSel();
}
function markShareDrop(rel) {
  document.querySelectorAll('#share-files .tnode.drop').forEach((el) => el.classList.remove('drop'));
  if (rel) document.querySelector(`#share-files .tnode.dir[data-rel="${CSS.escape(rel)}"]`)?.classList.add('drop');
}

// Bırakma noktası (kullanılamaz durumdaki) sohbet/klasör panelinin üzerinde mi?
function sidePanelAt(pos) {
  if (!pos) return false;
  const r = window.devicePixelRatio || 1;
  return !!document.elementFromPoint(pos.x / r, pos.y / r)?.closest('#chat-view, #share-view');
}

api.onDragDrop((event) => {
  const p = event.payload;
  // Kilitliyken sürükle-bırak hiçbir şey yapmaz (pencereye bırakılan dosya gönderilmesin).
  if (lockVisible()) return endDrag();
  if (modalKind === 'incoming' || modalKind === 'welcome') return;
  if (p.type === 'enter' || p.type === 'over') {
    if (p.paths) state.dragPaths = p.paths;
    document.body.classList.add('dragging');
    if (batch) $('#drop-msg').textContent = 'Listeye eklemek için bırakın';
    else if (chatDropAt(p.position)) $('#drop-msg').textContent = `Bırak → ${state.chats.get(state.openChat)?.name || 'sohbet'}`;
    else if (shareDropTarget() && shareDropAt(p.position)) {
      const rel = shareDropFolder(p.position);
      markShareDrop(rel);
      $('#drop-msg').textContent = `“${rel ? rel.split('/').pop() : shareDropTarget().name}” klasörüne eklemek için bırakın`;
    }
    else updateDragTarget(p.position);
  } else if (p.type === 'leave') {
    endDrag();
  } else if (p.type === 'drop') {
    const id = batch ? null : peerIdAt(p.position);
    const offFp = batch || id ? null : offlineFpAt(p.position);
    const paths = p.paths?.length ? p.paths : state.dragPaths;
    endDrag();
    state.dragPaths = null;
    if (!paths?.length) return;
    // Güncelleme paketi bırakıldıysa gönderme, içe aktar.
    if (paths.length === 1 && /\.nbupdate$/i.test(paths[0])) return importUpdate(paths[0]);
    // "Toplu gönder" penceresi açıksa bırakılanlar listeye eklenir.
    if (batch) return batch.add(paths);
    // Açık sohbetin üzerine bırakıldıysa o sohbete (kişiye ya da gruba) gider.
    if (!modalKind && chatDropAt(p.position)) return sendToChat(paths);
    // Açık (ve kilidi açık) ortak klasörün üzerine bırakıldıysa oraya eklenir.
    if (!modalKind && shareDropTarget() && shareDropAt(p.position)) return addToShare(shareDropTarget().id, paths, shareDropFolder(p.position));
    // Kullanılamayan bir sohbet/klasör panelinin üzerine bırakıldı (çevrimdışı kişi, ayrılınan
    // grup, kilitli klasör): başka birine gitmesin.
    // Kapalı kişinin kartına bırakıldı: kişi açılınca gönderilir.
    if (!modalKind && offFp) return queueFiles(offFp, paths);
    if (!modalKind && !id && sidePanelAt(p.position)) {
      return toast('Buraya dosya gönderilemiyor (kişi çevrimdışı ya da klasör kullanılamıyor)', { type: 'error' });
    }
    if (modalKind) closeModal();
    const peer = state.peers.find((x) => x.id === id) || (state.peers.length === 1 ? state.peers[0] : null);
    if (peer) sendPaths(peer, paths);
    else if (state.peers.length === 0) toast('Ağda gönderilecek cihaz yok', { type: 'error' });
    else showBatch(paths);
  }
});

// ───────────────────────────── Başlangıç ─────────────────────────────

async function takePendingSend() {
  const paths = await api.invoke('take_pending_send').catch(() => []);
  if (!paths?.length) return;
  openSendBatch(paths);
}

// Gezgin'den gelen yolları "Toplu gönder"de açar; gelen istek / karşılama ekranı / kilit
// açıkken bekler, açık bir Toplu gönder varsa ona ekler.
function openSendBatch(paths) {
  if (lockVisible() || modalKind === 'incoming' || modalKind === 'welcome') {
    return setTimeout(() => openSendBatch(paths), 1500);
  }
  if (batch) return batch.add(paths);
  const peers = state.peers.filter((p) => !p.blocked);
  if (!peers.length) return toast('Ağda gönderilecek cihaz yok', { type: 'error' });
  showBatch(paths, peers.length === 1 ? [peers[0].id] : []);
}

async function refreshSnapshot() {
  const snap = await api.invoke('get_snapshot');
  state.device = snap.device;
  state.ips = snap.ips;
  state.settings = snap.settings;
  state.peers = snap.peers;
  return snap;
}

// ───────────────────────────── Geliştirme kutusu ─────────────────────────────
// Herkes bir sonraki sürüm için fikir ya da hata yazar; yazılanlar ağdaki herkese, yazarın
// adıyla görünür (arka uç: node/feedback.rs). Pencere bunu gönderimden önce açıkça söyler.

const FB_SEEN_KEY = 'ff-feedback-seen';     // en son görülen kaydın zamanı (rozet için)
const FB_ACK_KEY = 'ff-feedback-public-ok'; // "herkes görecek" uyarısı onaylandı mı
const FB_MAX = 1000;
const FB_KINDS = {
  idea: { label: 'Fikir / istek', short: 'Fikir', emoji: '💡', ph: 'Ör. Sohbette mesajları sabitleyebilmek istiyorum, çünkü…' },
  bug: { label: 'Hata', short: 'Hata', emoji: '🐞', ph: 'Ne yaptınız, ne oldu, ne olmasını beklerdiniz? Ör. Klasör gönderirken %90\'da takılıyor…' },
};
// Yayıncının koyduğu durumlar (imzalı; yalnızca yayıncının bilgisayarında değiştirilebilir).
const FB_STATUS = {
  planned: { label: 'Planlandı', emoji: '🗓️' },
  doing: { label: 'Yapılıyor', emoji: '🔨' },
  done: { label: 'Yapıldı', emoji: '✅' },
  declined: { label: 'Yapılmayacak', emoji: '🚫' },
};
state.feedback = [];
state.feedbackMeta = { publisher: false, system: '' };
const fbUi = { kind: 'idea', filter: 'all', sort: 'new', draft: '', withSystem: true };

function fbAgo(ms) {
  const d = Date.now() - ms;
  if (d < 60e3) return 'az önce';
  if (d < 3600e3) return `${Math.round(d / 60e3)} dk önce`;
  if (d < 86400e3) return `${Math.round(d / 3600e3)} sa önce`;
  if (d < 7 * 86400e3) return `${Math.round(d / 86400e3)} gün önce`;
  return new Date(ms).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}

function fbSeenAt() {
  try { return Number(localStorage.getItem(FB_SEEN_KEY)) || 0; } catch { return 0; }
}

function renderFeedbackBadge() {
  const seen = fbSeenAt();
  const fresh = state.feedback.filter((f) => !f.mine && f.createdAt > seen).length;
  const b = $('#feedback-badge');
  b.hidden = fresh === 0;
  b.textContent = fresh > 99 ? '99+' : fresh;
}

function markFeedbackSeen() {
  const latest = Math.max(0, ...state.feedback.map((f) => f.createdAt));
  if (latest > fbSeenAt()) try { localStorage.setItem(FB_SEEN_KEY, String(latest)); } catch { /* yok say */ }
  renderFeedbackBadge();
}

function onFeedback(list) {
  state.feedback = list || [];
  renderFeedbackBadge();
  if (modalKind === 'feedback') { renderFeedbackList(); markFeedbackSeen(); }
}

/** Kendi isteğimiz yapıldı (yayıncı "yapıldı" dedi). */
function onFeedbackDone({ text, version }) {
  toast(`🎉 İsteğiniz ${version ? `v${version} sürümünde ` : ''}yapıldı: ${text}`, { type: 'success', timeout: 10000, action: 'Gör', onAction: () => openFeedback() });
}

function fbStatusChip(f) {
  const s = FB_STATUS[f.status];
  if (!s) return '';
  const label = f.status === 'done' && f.statusVersion ? `v${f.statusVersion} sürümünde geldi` : s.label;
  return `<span class="gk-status ${esc(f.status)}">${s.emoji} ${esc(label)}</span>`;
}

/** (Yalnızca yayıncı) durum seçici. "Yapıldı" için sürüm kutusu da görünür. */
function fbAdminRow(f) {
  if (!state.feedbackMeta.publisher) return '';
  const ver = f.statusVersion || RELEASE_NOTES[0]?.version || '';
  return `<div class="gk-admin" data-admin="${esc(f.id)}">
    <span class="muted">Yayıncı:</span>
    <select class="input gk-st-select">
      <option value="" ${!f.status ? 'selected' : ''}>Durum yok</option>
      ${Object.entries(FB_STATUS).map(([k, s]) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${s.emoji} ${esc(s.label)}</option>`).join('')}
    </select>
    <input class="input gk-st-ver" value="${esc(ver)}" placeholder="1.15.0" title="Yapıldıysa hangi sürümde geldi" ${f.status === 'done' ? '' : 'hidden'} />
  </div>`;
}

function fbCard(f) {
  const k = FB_KINDS[f.kind] || FB_KINDS.idea;
  const who = f.mine ? 'Siz' : f.authorName;
  const n = f.voters?.length || 0;
  const voterNames = (f.voters || []).map((fp) => (fp === myFp() ? 'Siz' : officeName(fp))).join(', ');
  const voteTitle = f.mine ? 'Kendi yazdığınıza oy veremezsiniz' : f.myVote ? 'Oyunuzu geri alın' : 'Ben de istiyorum (+1)';
  return `
    <article class="gk-item ${esc(f.kind)} ${f.status ? `st-${esc(f.status)}` : ''}" data-id="${esc(f.id)}">
      <span class="avatar xs" style="background:${grad(f.author)}">${face(f.author, f.authorName)}</span>
      <div class="gk-body">
        <div class="gk-meta">
          <b>${esc(who)}</b>
          <span class="gk-kind ${esc(f.kind)}">${k.emoji} ${esc(k.short)}</span>
          ${fbStatusChip(f)}
          <span class="muted">${esc(fbAgo(f.createdAt))}${f.appVersion ? ` · v${esc(f.appVersion)}` : ''}${f.system ? ` · ${esc(f.system)}` : ''}</span>
          ${f.mine ? `<span class="gk-reach muted" title="Kaydınızı alan bilgisayar sayısı">${ic.users}${f.delivered}</span>
            <button class="icon-btn sm gk-del" data-del="${esc(f.id)}" title="Herkesten sil">${ic.trash}</button>` : ''}
        </div>
        <p class="gk-text">${esc(f.text)}</p>
        ${fbAdminRow(f)}
      </div>
      <button class="gk-vote ${f.myVote ? 'on' : ''}" data-vote="${esc(f.id)}" ${f.mine ? 'disabled' : ''}
        title="${esc(voteTitle)}${voterNames ? ` · ${esc(voterNames)}` : ''}">
        <span aria-hidden="true">👍</span><b>${n}</b>
      </button>
    </article>`;
}

function renderFeedbackList() {
  const root = $('#gk-list');
  if (!root) return;
  const all = state.feedback;
  const count = (fn) => all.filter(fn).length;
  const filters = [
    ['all', 'Tümü', all.length],
    ['idea', '💡 Fikirler', count((f) => f.kind === 'idea')],
    ['bug', '🐞 Hatalar', count((f) => f.kind === 'bug')],
    ['done', '✅ Yapılanlar', count((f) => f.status === 'done')],
    ['mine', 'Benimkiler', count((f) => f.mine)],
  ];
  $('#gk-filters').innerHTML = filters.map(([key, label, n]) =>
    `<button class="${fbUi.filter === key ? 'on' : ''}" data-filter="${key}">${label} <i>${n}</i></button>`).join('');
  $('#gk-sort').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.sort === fbUi.sort));
  const match = (f) => {
    if (fbUi.filter === 'all') return true;
    if (fbUi.filter === 'mine') return f.mine;
    if (fbUi.filter === 'done') return f.status === 'done';
    return f.kind === fbUi.filter;
  };
  const shown = all.filter(match);
  if (fbUi.sort === 'top') shown.sort((a, b) => (b.voters?.length || 0) - (a.voters?.length || 0) || b.createdAt - a.createdAt);
  root.innerHTML = shown.length ? shown.map(fbCard).join('') : `
    <div class="gk-empty">
      <div class="gk-empty-art" aria-hidden="true">${fbUi.filter === 'bug' ? '🐞' : fbUi.filter === 'done' ? '✅' : '💡'}</div>
      <b>${all.length ? 'Bu filtrede kayıt yok' : 'Henüz kimse yazmadı'}</b>
      <span class="muted small">${all.length ? 'Başka bir filtre seçin.' : 'İlk fikri siz yazın; ağdaki herkes görecek.'}</span>
    </div>`;
}

function renderSystemRow(m) {
  const row = m.querySelector('#gk-sys-row');
  row.hidden = fbUi.kind !== 'bug';
  m.querySelector('#gk-sys-label').textContent = `v${state.update?.current || RELEASE_NOTES[0]?.version || '?'}${state.feedbackMeta.system ? ` · ${state.feedbackMeta.system}` : ''}`;
}

function openFeedback() {
  let acked = false;
  try { acked = localStorage.getItem(FB_ACK_KEY) === '1'; } catch { /* yok say */ }
  // Yayıncı mı, sistem bilgisi: bir kez sorulur, gelince liste yeniden çizilir.
  api.invoke('feedback_meta').then((meta) => {
    state.feedbackMeta = meta || state.feedbackMeta;
    if (modalKind === 'feedback') { renderFeedbackList(); renderSystemRow($('#modal-root .modal')); }
  }).catch(() => {});
  const m = openModal('feedback', `
    <div class="gk-head">
      <div class="modal-icon gk-icon">💡</div>
      <div>
        <h3>Geliştirme kutusu</h3>
        <p class="lead">Bir sonraki sürümde ne olsun, ne düzelsin? Yazın, herkes görsün.</p>
      </div>
    </div>
    <div class="gk-public" role="note">
      <span class="gk-public-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></span>
      <div><b>Herkese açıktır.</b> Yazdıklarınız ağdaki <b>tüm Nearby kullanıcılarına adınızla birlikte</b> görünür.
        Şifre, kişisel bilgi ya da gizli iş bilgisi yazmayın.</div>
    </div>
    <div class="gk-compose">
      <div class="seg gk-kinds" role="tablist">${Object.entries(FB_KINDS).map(([key, k]) =>
        `<button class="${fbUi.kind === key ? 'on' : ''}" data-kind="${key}">${k.emoji} ${esc(k.label)}</button>`).join('')}</div>
      <textarea class="input gk-input" id="gk-text" rows="3" maxlength="${FB_MAX}" placeholder="${esc(FB_KINDS[fbUi.kind].ph)}">${esc(fbUi.draft)}</textarea>
      <label class="check small gk-sys" id="gk-sys-row" hidden>
        <input type="checkbox" id="gk-sys" ${fbUi.withSystem ? 'checked' : ''} />
        Sürüm ve sistem bilgisini ekle <span class="muted" id="gk-sys-label"></span>
      </label>
      <div class="gk-compose-foot">
        <label class="check small gk-ack" ${acked ? 'hidden' : ''}><input type="checkbox" id="gk-ack" /> Yazdıklarımı herkesin göreceğini anladım</label>
        <span class="spacer"></span>
        <span class="gk-count muted small" id="gk-count">0 / ${FB_MAX}</span>
        <button class="btn" id="gk-send">Herkese gönder</button>
      </div>
      <div class="err" id="gk-err"></div>
    </div>
    <div class="gk-list-head">
      <div class="seg gk-filters" id="gk-filters"></div>
      <div class="seg gk-sort" id="gk-sort" title="Sıralama">
        <button data-sort="new">En yeni</button><button data-sort="top">👍 En çok istenen</button>
      </div>
    </div>
    <div class="gk-list" id="gk-list"></div>
    <div class="foot"><button class="btn ghost" data-close>Kapat</button></div>`);

  const ta = m.querySelector('#gk-text');
  const count = () => {
    const n = ta.value.length;
    m.querySelector('#gk-count').textContent = `${n} / ${FB_MAX}`;
    m.querySelector('#gk-count').classList.toggle('warn', n > FB_MAX * 0.9);
  };
  ta.addEventListener('input', () => { fbUi.draft = ta.value; count(); m.querySelector('#gk-err').textContent = ''; });
  count();
  renderSystemRow(m);
  setTimeout(() => ta.focus(), 30);
  m.querySelector('#gk-ack').addEventListener('change', () => { m.querySelector('#gk-err').textContent = ''; });
  m.querySelector('#gk-sys').addEventListener('change', (e) => { fbUi.withSystem = e.target.checked; });

  m.querySelector('.gk-kinds').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    fbUi.kind = b.dataset.kind;
    m.querySelectorAll('.gk-kinds button').forEach((x) => x.classList.toggle('on', x === b));
    ta.placeholder = FB_KINDS[fbUi.kind].ph;
    renderSystemRow(m);
    ta.focus();
  });
  m.querySelector('#gk-filters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    fbUi.filter = b.dataset.filter;
    renderFeedbackList();
  });
  m.querySelector('#gk-sort').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    fbUi.sort = b.dataset.sort;
    renderFeedbackList();
  });
  const list = m.querySelector('#gk-list');
  list.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-vote]');
    if (v && !v.disabled) {
      const f = state.feedback.find((x) => x.id === v.dataset.vote);
      if (f) await call('feedback_vote', { id: f.id, on: !f.myVote }).catch(() => {});
      return;
    }
    const d = e.target.closest('[data-del]');
    if (!d) return;
    // Onay penceresi bu pencerenin yerine açılır; sonra geri dönülür (taslak korunur).
    const ok = await confirmDialog('Kayıt herkesten silinsin mi?', 'Kayıt ağdaki tüm bilgisayarlardan kalkar.', 'Herkesten sil', true);
    if (ok) await call('feedback_delete', { id: d.dataset.del }).catch(() => {});
    openFeedback();
  });
  // Yayıncı: durum ve sürüm.
  const setStatus = async (row) => {
    const status = row.querySelector('.gk-st-select').value;
    const ver = row.querySelector('.gk-st-ver');
    ver.hidden = status !== 'done';
    await call('feedback_set_status', { id: row.dataset.admin, status, version: status === 'done' ? ver.value.trim() : '' }).catch(() => {});
  };
  list.addEventListener('change', (e) => {
    const row = e.target.closest('[data-admin]');
    if (row && (e.target.matches('.gk-st-select') || e.target.matches('.gk-st-ver'))) setStatus(row);
  });

  const send = async () => {
    const err = m.querySelector('#gk-err');
    const text = ta.value.trim();
    if (text.length < 5) { err.textContent = 'Biraz daha ayrıntı yazın'; ta.focus(); return; }
    const ack = m.querySelector('#gk-ack');
    if (!acked && !ack.checked) {
      err.textContent = 'Göndermeden önce herkesin göreceğini onaylayın';
      m.querySelector('.gk-ack').classList.remove('shake');
      void m.offsetWidth;
      m.querySelector('.gk-ack').classList.add('shake');
      return;
    }
    const btn = m.querySelector('#gk-send');
    btn.disabled = true;
    try {
      const f = await api.invoke('feedback_create', { kind: fbUi.kind, text, includeSystem: fbUi.withSystem });
      if (!acked) { acked = true; try { localStorage.setItem(FB_ACK_KEY, '1'); } catch { /* yok say */ } m.querySelector('.gk-ack').hidden = true; }
      if (!state.feedback.some((x) => x.id === f.id)) state.feedback = [f, ...state.feedback];
      ta.value = ''; fbUi.draft = ''; count(); err.textContent = '';
      if (!['all', 'mine', f.kind].includes(fbUi.filter)) fbUi.filter = 'all';
      renderFeedbackList();
      toast('Gönderildi · ağdaki herkes görecek', { type: 'success' });
    } catch (e) {
      err.textContent = String(e);
    } finally {
      btn.disabled = false;
    }
  };
  m.querySelector('#gk-send').onclick = send;
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  m.querySelector('[data-close]').onclick = closeModal;

  renderFeedbackList();
  markFeedbackSeen();
}
$('#btn-feedback').onclick = () => openFeedback();

// ───────────────────────────── Sürüm notları ─────────────────────────────
// Güncellemeden sonraki ilk açılışta bir kez gösterilir; Ayarlar → "Yenilikler" ile yeniden açılır.

// Notlar artık görsellerle anlatılır: her madde bir çizim (NOTE_ART), kısa bir başlık ve tek
// satırlık açıklamadır. Uzun paragraf yazılmaz. Yeni sürümde:
//   { tag: 'new' | 'better' | 'fix', art: '<NOTE_ART anahtarı>', title: '2–3 kelime', text: 'tek kısa cümle' }
// Gerçek ekran görüntüsü kullanmak için `img: 'notes/1.14.0-kutu.png'` verilir (dosya ui/notes/
// altına konur, 16:9 önerilir); `img` varsa çizim yerine o gösterilir.

/** Sürüm notu çizimleri (160×90). Renkler temadan gelir: .s yüzey, .a vurgu, .as açık vurgu,
 *  .m gri, .al vurgu çizgi, .ml gri çizgi, .ok yeşil, .no kırmızı. */
const NOTE_ART = {
  recap: `
    <rect class="s" x="24" y="16" width="38" height="60" rx="8" transform="rotate(-10 43 46)"/>
    <rect class="s" x="98" y="16" width="38" height="60" rx="8" transform="rotate(10 117 46)"/>
    <rect class="a" x="58" y="8" width="44" height="74" rx="9"/>
    <rect x="63" y="13" width="10" height="2.5" rx="1.25" style="fill:#fff"/><rect x="75" y="13" width="10" height="2.5" rx="1.25" style="fill:#fff;opacity:.5"/><rect x="87" y="13" width="10" height="2.5" rx="1.25" style="fill:#fff;opacity:.5"/>
    <rect x="66" y="52" width="6" height="18" rx="2" style="fill:#fff;opacity:.7"/><rect x="75" y="40" width="6" height="30" rx="2" style="fill:#fff"/><rect x="84" y="46" width="6" height="24" rx="2" style="fill:#fff;opacity:.85"/>
    <rect x="66" y="24" width="28" height="4" rx="2" style="fill:#fff;opacity:.9"/>
    <circle class="ok" cx="20" cy="20" r="4"/><circle class="a" cx="142" cy="72" r="5"/><circle class="m" cx="146" cy="18" r="3"/><circle class="ok" cx="112" cy="82" r="3"/>`,
  delivered: `
    <circle class="as" cx="100" cy="45" r="30"/><circle class="s" cx="100" cy="45" r="22"/>
    <circle class="m" cx="100" cy="39" r="7"/><path class="m" d="M86 60a14 12 0 0 1 28 0z"/>
    <path class="al" d="M100 11a34 34 0 0 1 34 34" stroke-dasharray="3 5"/>
    <rect class="a" x="24" y="34" width="22" height="28" rx="3" transform="rotate(-12 35 48)"/><path d="M29 44h12M29 50h9" style="stroke:#fff;stroke-width:2.5;stroke-linecap:round" transform="rotate(-12 35 48)"/>
    <path class="al" d="M50 42q20-14 34-6" stroke-dasharray="4 4"/>
    <circle class="ok" cx="122" cy="64" r="10"/><path d="M117 64l4 4 7-8" style="fill:none;stroke:#fff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round"/>`,
  ink: `
    <rect class="s" x="20" y="8" width="120" height="68" rx="6"/><rect class="as" x="26" y="14" width="108" height="56" rx="3"/>
    <rect class="m" x="68" y="78" width="24" height="5" rx="2"/>
    <path d="M44 52q10-26 24-8t26-12 20 10" style="fill:none;stroke:#ff3b5c;stroke-width:4;stroke-linecap:round"/>
    <circle cx="96" cy="38" r="12" style="fill:none;stroke:#ffcc00;stroke-width:3"/>
    <g transform="rotate(35 120 26)"><rect class="a" x="114" y="4" width="10" height="30" rx="3"/><path class="a" d="M114 34h10l-5 9z"/></g>
    <rect class="a" x="98" y="56" width="30" height="9" rx="4.5"/>`,
  dock: `
    <rect class="s" x="10" y="8" width="140" height="74" rx="6"/>
    <rect class="a" x="10" y="30" width="5" height="30" rx="2.5"/>
    <rect class="as" x="18" y="16" width="52" height="58" rx="8"/>
    <circle class="a" cx="32" cy="32" r="7"/><circle class="m" cx="52" cy="32" r="7"/><circle class="m" cx="32" cy="54" r="7"/><circle class="ok" cx="52" cy="54" r="7"/>
    <rect class="s" x="108" y="34" width="22" height="28" rx="3"/><path class="m" d="M113 44h12M113 50h9" style="stroke-width:2.5"/>
    <path class="al" d="M104 46q-24-6-42 4" stroke-dasharray="4 4"/><path class="al" d="M66 46l-5 5 7 1"/>`,
  feedback: `
    <rect class="s" x="12" y="16" width="52" height="24" rx="8"/><rect class="m" x="20" y="24" width="32" height="3.5" rx="1.75"/><rect class="m" x="20" y="30.5" width="22" height="3.5" rx="1.75"/>
    <rect class="s" x="96" y="50" width="52" height="24" rx="8"/><rect class="m" x="104" y="58" width="34" height="3.5" rx="1.75"/><rect class="m" x="104" y="64.5" width="20" height="3.5" rx="1.75"/>
    <circle class="as" cx="80" cy="42" r="22"/>
    <path class="a" d="M80 24a12 12 0 0 0-7.2 21.6c1.2 1 2 2.4 2 4V52h10.4v-2.4c0-1.6.8-3 2-4A12 12 0 0 0 80 24z"/>
    <rect class="a" x="75" y="54.5" width="10" height="3" rx="1.5"/><rect class="a" x="76.5" y="59.5" width="7" height="3" rx="1.5"/>
    <path class="al" d="M80 14v4M98 22l-3 3M62 22l3 3"/>
    <circle class="ok" cx="22" cy="58" r="7"/><circle class="a" cx="138" cy="24" r="7"/><circle class="m" cx="40" cy="70" r="5"/>`,
  seat: `
    <rect class="as" x="10" y="62" width="140" height="8" rx="4"/>
    <g><rect class="s" x="26" y="24" width="30" height="26" rx="7"/><rect class="s" x="22" y="48" width="38" height="9" rx="4"/><rect class="m" x="39" y="57" width="4" height="7"/><circle class="m" cx="41" cy="17" r="7"/></g>
    <g><rect class="a" x="104" y="24" width="30" height="26" rx="7"/><rect class="a" x="100" y="48" width="38" height="9" rx="4"/><rect class="m" x="117" y="57" width="4" height="7"/><circle class="ok" cx="119" cy="17" r="7"/></g>
    <path class="al" d="M66 30q14-12 28 0M90 26l4 4-5 2M94 46q-14 12-28 0M70 50l-4-4 5-2"/>`,
  phoneText: `
    <rect class="s" x="16" y="12" width="34" height="66" rx="7"/><rect class="as" x="21" y="20" width="24" height="44" rx="3"/>
    <rect class="a" x="24" y="32" width="18" height="10" rx="3"/><rect class="m" x="29" y="70" width="8" height="2.5" rx="1.25"/>
    <path class="al" d="M56 45h30M80 39l6 6-6 6" stroke-dasharray="4 4"/>
    <rect class="s" x="94" y="22" width="56" height="38" rx="4"/><rect class="m" x="88" y="62" width="68" height="5" rx="2.5"/>
    <rect class="a" x="110" y="30" width="24" height="24" rx="4"/><rect class="s" x="116" y="27" width="12" height="6" rx="2"/><path class="ml" d="M115 40h14M115 46h9" style="stroke:#fff"/>`,
  visualNotes: `
    <rect class="s" x="14" y="18" width="40" height="54" rx="6"/><rect class="as" x="18" y="22" width="32" height="22" rx="3"/><circle class="a" cx="28" cy="31" r="5"/><rect class="m" x="18" y="50" width="24" height="3.5" rx="1.75"/><rect class="m" x="18" y="57" width="16" height="3.5" rx="1.75"/>
    <rect class="s" x="60" y="12" width="40" height="60" rx="6"/><rect class="a" x="64" y="16" width="32" height="26" rx="3"/><path d="M68 38l8-9 6 6 4-4 6 7z" fill="#fff" opacity=".8"/><rect class="m" x="64" y="48" width="26" height="3.5" rx="1.75"/><rect class="m" x="64" y="55" width="18" height="3.5" rx="1.75"/>
    <rect class="s" x="106" y="18" width="40" height="54" rx="6"/><rect class="as" x="110" y="22" width="32" height="22" rx="3"/><path class="al" d="M118 33l4 4 8-8"/><rect class="m" x="110" y="50" width="22" height="3.5" rx="1.75"/><rect class="m" x="110" y="57" width="14" height="3.5" rx="1.75"/>`,
  composer: `
    <rect class="s" x="12" y="20" width="136" height="50" rx="10"/>
    <rect class="as" x="20" y="34" width="96" height="22" rx="8"/><rect class="m" x="28" y="43" width="44" height="4" rx="2"/>
    <circle class="a" cx="132" cy="45" r="11"/><path d="M127 45h9M132.5 41l4 4-4 4" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path class="al" d="M12 30h-6M12 60h-6M154 30h-6M154 60h-6" stroke-dasharray="2 3"/>`,
  pin: `
    <rect class="s" x="22" y="10" width="116" height="72" rx="8"/>
    <rect class="as" x="28" y="16" width="104" height="16" rx="5"/><path class="a" d="M36 19h7l-1 4 3 3h-11l3-3z"/><rect class="a" x="39.3" y="26" width="1.6" height="4"/>
    <rect class="a" x="50" y="21" width="64" height="4" rx="2"/>
    <rect class="as" x="32" y="40" width="58" height="12" rx="6"/><rect class="a" x="70" y="56" width="58" height="12" rx="6"/><rect class="as" x="32" y="72" width="40" height="6" rx="3"/>
    <path class="al" d="M80 32v4" stroke-dasharray="2 2"/>`,
  search: `
    <rect class="s" x="12" y="14" width="88" height="62" rx="8"/>
    <rect class="as" x="20" y="24" width="56" height="9" rx="4.5"/><rect class="as" x="20" y="40" width="44" height="9" rx="4.5"/><rect class="a" x="20" y="56" width="64" height="9" rx="4.5"/>
    <circle class="s" cx="112" cy="42" r="22" style="stroke-width:4;stroke:var(--accent)"/><circle class="as" cx="112" cy="42" r="15"/>
    <path class="al" d="M128 58l16 16" style="stroke-width:6"/>
    <rect class="a" x="103" y="39" width="18" height="6" rx="3"/>`,
  office: `
    <rect class="s" x="10" y="10" width="140" height="70" rx="6"/>
    <path class="ml" d="M10 32h46V10M104 10v22h46"/>
    <rect class="as" x="70" y="42" width="66" height="12" rx="3"/><rect class="as" x="70" y="62" width="66" height="12" rx="3"/><rect class="as" x="18" y="46" width="32" height="22" rx="11"/>
    <circle class="a" cx="80" cy="38" r="3.5"/><circle class="a" cx="96" cy="38" r="3.5"/><circle class="ok" cx="112" cy="38" r="3.5"/><circle class="a" cx="128" cy="38" r="3.5"/>
    <circle class="a" cx="80" cy="58" r="3.5"/><circle class="m" cx="96" cy="58" r="3.5"/><circle class="a" cx="112" cy="58" r="3.5"/>`,
  offlineMsg: `
    <rect class="s" x="22" y="22" width="78" height="52" rx="7"/><path class="al" d="M24 26l37 26 37-26"/>
    <circle class="as" cx="112" cy="32" r="20"/><circle class="s" cx="112" cy="32" r="14"/><path class="al" d="M112 24v8l5 4"/>
    <path class="al" d="M118 66h26M138 60l6 6-6 6" stroke-dasharray="3 3"/>`,
  contacts: `
    <rect class="s" x="14" y="20" width="62" height="50" rx="9"/><circle class="a" cx="45" cy="38" r="9"/><rect class="m" x="30" y="53" width="30" height="4" rx="2"/><circle class="ok" cx="66" cy="28" r="4"/>
    <rect class="s" x="84" y="20" width="62" height="50" rx="9" opacity=".75"/><circle class="m" cx="115" cy="38" r="9"/><rect class="m" x="100" y="53" width="30" height="4" rx="2"/>
    <circle class="s" cx="136" cy="28" r="6"/><path class="ml" d="M136 25v3l2 1.5"/>`,
  favorites: `
    <rect class="s" x="16" y="44" width="40" height="30" rx="7"/><circle class="m" cx="36" cy="56" r="6"/>
    <rect class="s" x="104" y="44" width="40" height="30" rx="7"/><circle class="m" cx="124" cy="56" r="6"/>
    <rect class="s" x="58" y="34" width="44" height="40" rx="8"/><circle class="a" cx="80" cy="50" r="8"/><rect class="m" x="68" y="62" width="24" height="4" rx="2"/>
    <path class="a" d="m80 6 4.6 9.4 10.4 1.5-7.5 7.3 1.8 10.3L80 29.6l-9.3 4.9 1.8-10.3-7.5-7.3 10.4-1.5z"/>`,
  screenShare: `
    <rect class="s" x="46" y="12" width="68" height="44" rx="5"/><rect class="as" x="51" y="17" width="58" height="34" rx="2"/><path class="a" d="M74 26v16l14-8z"/><rect class="m" x="72" y="58" width="16" height="6"/>
    <g><circle class="a" cx="22" cy="72" r="8"/><circle class="ok" cx="56" cy="78" r="8"/><circle class="a" cx="104" cy="78" r="8"/><circle class="a" cx="138" cy="72" r="8"/></g>
    <path class="al" d="M28 64l18-12M58 70l10-8M102 70l-10-8M132 64l-18-12" stroke-dasharray="3 3"/>`,
  autostart: `
    <rect class="s" x="10" y="58" width="140" height="20" rx="5"/><rect class="m" x="16" y="64" width="8" height="8" rx="2"/><rect class="m" x="28" y="64" width="8" height="8" rx="2"/>
    <rect class="a" x="120" y="62" width="12" height="12" rx="3"/><circle class="ok" cx="131" cy="63" r="3"/>
    <circle class="as" cx="80" cy="30" r="20"/><path class="al" d="M80 18v12M72 23a11 11 0 1 0 16 0" style="stroke-width:3.2"/>
    <path class="al" d="M100 38q18 6 22 20" stroke-dasharray="3 3"/>`,
  uiRefresh: `
    <circle class="a" cx="34" cy="45" r="16"/><circle class="ok" cx="66" cy="45" r="16" opacity=".85"/><circle cx="98" cy="45" r="16" fill="#e8743b" opacity=".85"/><circle cx="130" cy="45" r="16" fill="#d64f8a" opacity=".85"/>
    <path class="ml" d="M18 74h124" stroke-dasharray="2 4"/>`,
  imagesFolder: `
    <path class="as" d="M20 26a6 6 0 0 1 6-6h26l8 8h56a6 6 0 0 1 6 6v36a6 6 0 0 1-6 6H26a6 6 0 0 1-6-6z"/>
    <rect class="s" x="48" y="34" width="44" height="34" rx="4"/><circle class="a" cx="60" cy="45" r="4.5"/><path class="a" d="M52 64l12-12 8 8 6-6 10 10z"/>
    <circle class="a" cx="122" cy="34" r="9"/><path d="M118 34l3 3 5-6" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  windowSize: `
    <rect class="s" x="30" y="18" width="100" height="56" rx="6"/><rect class="as" x="30" y="18" width="100" height="10" rx="5"/>
    <circle class="no" cx="38" cy="23" r="2"/><circle class="m" cx="45" cy="23" r="2"/><circle class="ok" cx="52" cy="23" r="2"/>
    <rect class="as" x="38" y="34" width="40" height="32" rx="3"/><rect class="as" x="84" y="34" width="38" height="14" rx="3"/><rect class="as" x="84" y="52" width="38" height="14" rx="3"/>
    <path class="al" d="M12 46h12M18 40l-6 6 6 6M148 46h-12M142 40l6 6-6 6"/>`,
  msgQueue: `
    <rect class="s" x="14" y="24" width="40" height="16" rx="8"/><rect class="s" x="14" y="46" width="52" height="16" rx="8"/>
    <rect class="a" x="96" y="24" width="50" height="16" rx="8"/><rect class="a" x="96" y="46" width="40" height="16" rx="8"/>
    <path class="al" d="M62 32h26M82 26l6 6-6 6"/><path class="al" d="M74 54h14M82 48l6 6-6 6"/>
    <path class="ml" d="M30 70a10 10 0 1 0 0-.1M24 66l6 4-2 6"/>`,
  shield: `
    <path class="as" d="M80 12l30 11v20c0 18-13 29-30 35-17-6-30-17-30-35V23z"/>
    <path class="a" d="M80 20l22 8v15c0 13-9 21-22 26-13-5-22-13-22-26V28z"/>
    <path d="M70 45l7 7 14-14" stroke="#fff" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <circle class="m" cx="28" cy="40" r="6"/><circle class="m" cx="132" cy="40" r="6"/><path class="ml" d="M34 40h10M126 40h-10" stroke-dasharray="2 3"/>`,
};

const NOTE_TAGS = {
  new: { label: 'Yeni', plural: 'yeni' },
  better: { label: 'İyileştirme', plural: 'iyileştirme' },
  fix: { label: 'Düzeltme', plural: 'düzeltme' },
};

const RELEASE_NOTES = [
  {
    version: '1.2.0',
    date: '9 Aralık 2026',
    items: [
      { tag: 'new', art: 'delivered', title: 'Güncellemeyi gönder', text: 'Eski sürümdeki kişiye kartından güncelleme teklif et.' },
      { tag: 'better', art: 'shield', title: 'Onaylı güncelleme', text: 'Yeni sürüm sessizce kurulmaz; Güncelle ya da Sonra deyin.' },
      { tag: 'better', art: 'windowSize', title: 'Mac ve Linux', text: 'Güncellemeler artık macOS ve Linux’ta da kurulur.' },
      { tag: 'new', art: 'uiRefresh', title: 'Yeni kurulum', text: 'Windows için yenilenen kurulum ekranı.' },
    ],
  },
  {
    version: '1.1.0',
    date: '9 Aralık 2026',
    items: [
      { tag: 'new', art: 'uiRefresh', title: 'English', text: 'Arayüz artık İngilizce de var. Ayarlar → Dil.' },
      { tag: 'better', art: 'office', title: 'Yeni 3B oda', text: 'Oda kişi sayısına göre büyür; kanepe köşesi ve kitaplıkla.' },
      { tag: 'better', art: 'phoneText', title: 'Telefon sayfası', text: 'Telefonun diline göre Türkçe ya da İngilizce açılır.' },
    ],
  },
  {
    version: '1.0.0',
    date: '8 Aralık 2026',
    items: [
      { tag: 'new', art: 'shield', title: 'Hoş geldiniz', text: 'Aynı ağdaki bilgisayarlar arasında şifreli, sunucusuz paylaşım.' },
      { tag: 'new', art: 'offlineMsg', title: 'Mesaj ve dosya', text: 'Kapalı kişiye bile yaz ya da dosya bırak; açınca ulaşır.' },
      { tag: 'new', art: 'screenShare', title: 'Ekran paylaşımı', text: 'Ekranını birden fazla kişi izler, üstüne çizer.' },
      { tag: 'new', art: 'phoneText', title: 'Telefon', text: 'QR kodla telefondan dosya ve yazı gönder.' },
      { tag: 'new', art: 'dock', title: 'Kenar bırakma alanı', text: 'Dosyayı ekran kenarına sürükle, kişiye bırak.' },
      { tag: 'new', art: 'office', title: '3B görünüm', text: 'Herkes tek bir 3B odada; kim kime ne gönderiyor gör.' },
      { tag: 'new', art: 'recap', title: 'Özetim', text: 'Yılın ve haftanın hikâyesi.' },
    ],
  },
];
const NOTES_SEEN_KEY = 'ff-notes-seen';

function noteVisual(it) {
  if (it.img) return `<img src="${esc(it.img)}" alt="" draggable="false" loading="lazy">`;
  const art = NOTE_ART[it.art];
  return art ? `<svg viewBox="0 0 160 90" aria-hidden="true">${art}</svg>` : '<span class="rn-noart">✨</span>';
}

const TOUR_SEEN_KEY = 'ff-tour-seen';

function showReleaseNotes(version = RELEASE_NOTES[0].version, { auto = false } = {}) {
  const n = RELEASE_NOTES.find((x) => x.version === version) || RELEASE_NOTES[0];
  const big = n.items.filter((it) => it.tag !== 'fix');
  const fixes = n.items.filter((it) => it.tag === 'fix');
  const counts = Object.keys(NOTE_TAGS).map((t) => [t, n.items.filter((it) => it.tag === t).length]).filter(([, c]) => c);
  // Geliştirme kutusundan gelip bu sürümde yapılan istekler (yayıncı "yapıldı · vX" dedi).
  const fromYou = (state.feedback || []).filter((f) => f.status === 'done' && f.statusVersion === n.version)
    .sort((a, b) => (b.voters?.length || 0) - (a.voters?.length || 0));
  const spots = n.items.filter((it) => it.spot);
  const card = (it, i) => `
    <figure class="rn-card t-${esc(it.tag)} ${i === 0 ? 'hero' : ''}" style="--d:${i * 60}ms">
      <div class="rn-art">${noteVisual(it)}</div>
      <figcaption>
        <span class="rn-tag">${esc(NOTE_TAGS[it.tag]?.label || '')}</span>
        <b>${esc(it.title)}</b>
        <span>${esc(it.text)}</span>
        ${it.spot ? `<button class="rn-where" data-spot="${n.items.indexOf(it)}">📍 Nerede?</button>` : ''}
      </figcaption>
    </figure>`;
  const m = openModal('notes', `
    <div class="rn-top">
      <div>
        <span class="rn-ver">v${esc(n.version)}</span>
        <h3>Neler yeni?</h3>
        <p class="lead">${esc(n.date)}</p>
      </div>
      <div class="rn-counts">${counts.map(([t, c]) => `<span class="rn-count t-${t}"><b>${c}</b> ${esc(NOTE_TAGS[t].plural)}</span>`).join('')}</div>
    </div>
    <div class="rn">
      <div class="rn-grid">${big.map(card).join('')}</div>
      ${fixes.length ? `
        <div class="rn-fixes">
          ${fixes.map((it) => `
            <div class="rn-fix">
              <div class="rn-fix-art">${noteVisual(it)}</div>
              <div><b>${esc(it.title)}</b><span>${esc(it.text)}</span></div>
            </div>`).join('')}
        </div>` : ''}
      ${fromYou.length ? `
        <div class="rn-you">
          <div class="rn-you-head">💬 Sizden gelenler <span class="muted">· geliştirme kutusundaki ${fromYou.length} istek bu sürümde yapıldı</span></div>
          <div class="rn-you-list">${fromYou.slice(0, 8).map((f) => `
            <div class="rn-you-item">
              <span class="avatar xs" style="background:${grad(f.author)}">${face(f.author, f.authorName)}</span>
              <span class="rn-you-text"><b>${esc(f.mine ? 'Siz' : f.authorName)}</b> ${esc(f.text.replace(/\s+/g, ' ').slice(0, 110))}</span>
              ${f.voters?.length ? `<span class="rn-you-votes">👍 ${f.voters.length}</span>` : ''}
            </div>`).join('')}</div>
        </div>` : ''}
    </div>
    <div class="foot">
      ${RELEASE_NOTES.length > 1 ? `<div class="rn-older">${RELEASE_NOTES.map((x) =>
        `<button class="${x.version === n.version ? 'on' : ''}" data-ver="${esc(x.version)}">v${esc(x.version)}</button>`).join('')}</div>` : ''}
      <span class="spacer"></span>
      ${spots.length ? '<button class="btn ghost" data-tour>📍 Ekranda göster</button>' : ''}
      <button class="btn" data-close>Harika</button>
    </div>`);
  m.querySelector('[data-close]').onclick = () => {
    closeModal();
    // Otomatik açılan notlardan sonra yeni düğmeler bir kez ekranda gösterilir.
    let toured = null;
    try { toured = localStorage.getItem(TOUR_SEEN_KEY); } catch { /* yok say */ }
    if (auto && spots.length && toured !== n.version) startTour(spots, n.version);
  };
  m.querySelector('[data-tour]')?.addEventListener('click', () => { closeModal(); startTour(spots, n.version); });
  m.querySelector('.rn-grid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-spot]');
    if (!b) return;
    closeModal();
    startTour([n.items[Number(b.dataset.spot)]], null);
  });
  m.querySelector('.rn-older')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ver]');
    if (b && b.dataset.ver !== n.version) showReleaseNotes(b.dataset.ver);
  });
  if (version === RELEASE_NOTES[0].version) try { localStorage.setItem(NOTES_SEEN_KEY, n.version); } catch { /* önemli değil */ }
}

// ───────────── Ekran turu: yeni düğmeleri sırayla vurgular ─────────────
// Notlardaki maddenin `spot: { el, tab?, text }` alanı: `el` vurgulanacak öğe, `tab` önce açılacak
// yan panel sekmesi. Görünmeyen öğeler atlanır. Esc ya da boş alana tıklama turu bitirir.

let tour = null;

function startTour(items, version) {
  endTour();
  const steps = items.filter((it) => it.spot);
  if (!steps.length) return;
  if (version) try { localStorage.setItem(TOUR_SEEN_KEY, version); } catch { /* yok say */ }
  const layer = document.createElement('div');
  layer.className = 'spot-layer';
  layer.innerHTML = '<div class="spot-hole"></div><div class="spot-tip" role="dialog" aria-live="polite"></div>';
  document.body.appendChild(layer);
  tour = { steps, i: -1, layer, onKey: null, onResize: null };
  tour.onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); endTour(); }
    if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); tourStep(1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); tourStep(-1); }
  };
  tour.onResize = () => tourPlace();
  document.addEventListener('keydown', tour.onKey, true);
  window.addEventListener('resize', tour.onResize);
  layer.addEventListener('click', (e) => {
    if (e.target.closest('[data-tour-next]')) return tourStep(1);
    if (e.target.closest('[data-tour-prev]')) return tourStep(-1);
    if (e.target.closest('[data-tour-end]') || !e.target.closest('.spot-tip')) endTour();
  });
  tourStep(1);
}

function endTour() {
  if (!tour) return;
  document.removeEventListener('keydown', tour.onKey, true);
  window.removeEventListener('resize', tour.onResize);
  tour.layer.remove();
  tour = null;
}

function tourTarget(step) {
  const el = document.querySelector(step.spot.el);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? el : null;
}

/** dir yönünde, görünür öğesi olan bir sonraki adıma geçer; kalmadıysa turu bitirir. */
function tourStep(dir) {
  if (!tour) return;
  let i = tour.i;
  for (;;) {
    i += dir;
    if (i < 0 || i >= tour.steps.length) { if (dir > 0) endTour(); return; }
    const s = tour.steps[i];
    if (s.spot.tab) {
      if (chatOpen()) closeChat();
      setTab(s.spot.tab);
    }
    if (tourTarget(s)) break;
  }
  tour.i = i;
  const s = tour.steps[i];
  const total = tour.steps.length;
  tour.layer.querySelector('.spot-tip').innerHTML = `
    <div class="spot-tip-art">${noteVisual(s)}</div>
    <div class="spot-tip-body">
      <span class="rn-tag">${esc(NOTE_TAGS[s.tag]?.label || 'Yeni')}${total > 1 ? ` · ${i + 1}/${total}` : ''}</span>
      <b>${esc(s.title)}</b>
      <p>${esc(s.spot.text || s.text)}</p>
      <div class="spot-tip-foot">
        ${total > 1 ? '<button class="btn ghost small" data-tour-end>Geç</button>' : ''}
        <span class="spacer"></span>
        ${i > 0 ? '<button class="btn ghost small" data-tour-prev>Geri</button>' : ''}
        <button class="btn small" data-tour-next autofocus>${i < total - 1 ? 'Sonraki' : 'Tamam'}</button>
      </div>
    </div>`;
  tourPlace();
  tour.layer.querySelector('[data-tour-next]')?.focus();
}

function tourPlace() {
  if (!tour || tour.i < 0) return;
  const el = tourTarget(tour.steps[tour.i]);
  if (!el) return endTour();
  const r = el.getBoundingClientRect();
  const pad = 6;
  const hole = tour.layer.querySelector('.spot-hole');
  Object.assign(hole.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
  const tip = tour.layer.querySelector('.spot-tip');
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const below = r.bottom + pad + 12 + th < window.innerHeight;
  const top = below ? r.bottom + pad + 12 : Math.max(10, r.top - pad - 12 - th);
  const left = Math.max(10, Math.min(window.innerWidth - tw - 10, r.left + r.width / 2 - tw / 2));
  Object.assign(tip.style, { left: `${left}px`, top: `${top}px` });
  tip.classList.toggle('above', !below);
  tip.style.setProperty('--arrow-x', `${Math.max(16, Math.min(tw - 16, r.left + r.width / 2 - left))}px`);
}

/** Güncellemeden sonraki ilk açılışta notları bir kez gösterir (yeni kurulumda göstermez). */
function maybeShowReleaseNotes() {
  const current = state.update?.current;
  const latest = RELEASE_NOTES[0].version;
  if (!current || current !== latest) return;
  let seen = null;
  try { seen = localStorage.getItem(NOTES_SEEN_KEY); } catch { /* yok say */ }
  if (seen === latest) return;
  if (!state.settings?.onboarded) {
    try { localStorage.setItem(NOTES_SEEN_KEY, latest); } catch { /* yok say */ }
    return;
  }
  // Başka bir pencere (gelen dosya, kilit) açıksa sonra dene.
  if (modalKind || lockVisible()) return setTimeout(maybeShowReleaseNotes, 4000);
  showReleaseNotes(latest, { auto: true });
}

// ───────────── Nearby özetin (haftalık / yıllık) ─────────────
// Her hafta başında (pazartesi ve sonrasındaki ilk açılış) geçen haftanın özeti bir kez gösterilir;
// Ayarlar → "Özetim" ile kapatılabilir. Aralıkta (ve ocağın ilk iki haftasında, geçen yıl için)
// yıllık özet bir kez gösterilir. Özet yalnızca bu bilgisayarda hesaplanır.

const RECAP_WEEK_KEY = 'ff-recap-week';
const RECAP_YEAR_KEY = 'ff-recap-year';
const RECAP_WEEKLY_KEY = 'ff-recap-weekly';
let recapMod = null;

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* yok say */ } };
const weeklyRecapOn = () => lsGet(RECAP_WEEKLY_KEY) !== 'off';

// Ekran kenarı bırakma alanı (ayar bu bilgisayarda; pencereyi Rust açar, bkz. lib.rs dock_set).
const DOCK_ON_KEY = 'ff-dock';
const DOCK_SIDE_KEY = 'ff-dock-side';
const dockPrefs = () => ({ enabled: lsGet(DOCK_ON_KEY) !== 'off', side: lsGet(DOCK_SIDE_KEY) === 'right' ? 'right' : 'left' });
function applyDock() {
  const p = dockPrefs();
  api.invoke('dock_set', { enabled: p.enabled, side: p.side }).catch(() => {});
}

/** Bu haftanın pazartesisi 00:00 (yerel). */
function weekStart(d = new Date()) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function recapRange(kind, year) {
  if (kind === 'week') {
    const to = weekStart();
    const from = new Date(to);
    from.setDate(from.getDate() - 7);
    const last = new Date(to.getTime() - 1);
    // "1–7 Aralık" / "December 1 – 7"
    const label = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long' }).formatRange(from, last);
    return { from: from.getTime(), to: to.getTime(), label };
  }
  const y = year ?? new Date().getFullYear();
  const from = new Date(y, 0, 1).getTime();
  const to = Math.min(Date.now(), new Date(y + 1, 0, 1).getTime());
  return { from, to, label: String(y) };
}

const recapActive = (d) => d && (d.transfers > 0 || d.messagesSent > 0);

async function fetchRecap(kind, year) {
  const r = recapRange(kind, year);
  const data = await api.invoke('recap', { from: r.from, to: r.to, tz: -new Date().getTimezoneOffset() });
  return { data, range: r };
}

/** Özeti açar. Dönüş: 'shown' (gösterildi), 'empty' (otomatikte etkinlik yok) ya da 'error'. */
async function openRecapKind(kind, { year, auto = false } = {}) {
  try {
    const [{ data, range }, mod] = await Promise.all([fetchRecap(kind, year), recapMod ||= import('./recap.js')]);
    if (auto && !recapActive(data)) return 'empty';
    if (modalKind) closeModal();
    mod.openRecap(data, { kind, range: range.label, esc, grad, face, myName: state.device?.name || state.settings?.deviceName || '' });
    return 'shown';
  } catch (e) {
    console.error('recap', e);
    if (!auto) toast(`Özet hazırlanamadı: ${e}`, { type: 'error' });
    return 'error';
  }
}

/** Açılışta: gerekiyorsa yıllık ya da haftalık özeti bir kez gösterir. */
async function maybeShowRecap() {
  if (!state.settings?.onboarded) return;
  if (modalKind || lockVisible() || tour || document.querySelector('.wr')) return setTimeout(maybeShowRecap, 5000);
  const now = new Date();
  const week = dayKey(weekStart(now));
  // Yıllık: aralıkta bu yıl, ocağın ilk iki haftasında geçen yıl.
  const year = now.getMonth() === 11 ? now.getFullYear() : now.getMonth() === 0 && now.getDate() <= 14 ? now.getFullYear() - 1 : null;
  // Özet yalnızca gerçekten gösterilince (ya da gösterilecek bir şey yoksa) "görüldü" sayılır;
  // hata olursa sonraki açılışta yeniden denenir.
  if (year != null && lsGet(RECAP_YEAR_KEY) !== String(year)) {
    const r = await openRecapKind('year', { year, auto: true });
    if (r === 'shown') {
      lsSet(RECAP_YEAR_KEY, String(year));
      // Aynı gün iki özet üst üste gelmesin: bu haftanınki de görülmüş sayılır.
      lsSet(RECAP_WEEK_KEY, week);
      return;
    }
    if (r === 'error') return;
  }
  if (!weeklyRecapOn() || lsGet(RECAP_WEEK_KEY) === week) return;
  if ((await openRecapKind('week', { auto: true })) !== 'error') lsSet(RECAP_WEEK_KEY, week);
}

async function init() {
  state.booted = true;
  // Tepsi menüsü ve bildirimler gibi yerel metinler arayüzle aynı dilde olsun.
  api.invoke('set_language', { lang: LANG }).catch(() => { /* eski çekirdek */ });
  const snap = await refreshSnapshot();
  applyTheme(state.settings);
  updateLockButton();
  state.chats = new Map((snap.conversations || []).map((c) => [c.fingerprint, c]));
  state.update = snap.update;
  state.avatars = new Map(Object.entries(snap.avatars || {}));
  state.shares = snap.shares || [];
  renderShares();
  state.polls = snap.polls || [];
  renderPolls();
  renderUpdateBar();
  renderMe();
  renderPeers();
  renderConvs();
  setTransfers(snap.transfers);
  setTimeout(maybeShowReleaseNotes, 1200);
  setTimeout(maybeShowRecap, 2600);
  applyDock();

  api.listen('peers', (e) => {
    state.peers = e.payload;
    renderPeers();
    renderConvs();
    renderChatHead();
    batch?.render();
  });
  api.listen('chat', (e) => onChat(e.payload));
  api.listen('avatar', (e) => {
    const { fingerprint, url } = e.payload;
    if (url) state.avatars.set(fingerprint, url); else state.avatars.delete(fingerprint);
    renderMe();
    renderPeers();
    renderConvs();
    renderChatHead();
  });
  api.listen('shares', (e) => onShares(e.payload));
  api.listen('polls', (e) => onPolls(e.payload));
  api.listen('feedback', (e) => onFeedback(e.payload));
  api.listen('feedback-done', (e) => onFeedbackDone(e.payload));
  api.invoke('feedback_list').then(onFeedback).catch(() => {});
  api.listen('share-files', (e) => { if (state.openShare === e.payload.id) loadShareFiles(); });
  api.listen('conversation', (e) => onConversation(e.payload));
  api.listen('notification-click', (e) => onNotificationClick(e.payload));
  api.listen('update-ready', async () => {
    state.update = await api.invoke('update_state').catch(() => state.update);
    renderUpdateBar();
  });
  api.listen('update-state', (e) => {
    const before = state.update?.latest;
    state.update = e.payload;
    renderUpdateBar();
    if (before !== state.update.latest) renderPeers();
  });
  api.listen('update-error', (e) => toast(e.payload.message, { type: 'error', timeout: 8000 }));
  api.listen('updated', (e) => toast(`Nearby güncellendi: v${e.payload.from} → v${e.payload.to}`, { type: 'success', timeout: 9000, action: 'Yenilikler', onAction: () => showReleaseNotes() }));
  api.listen('transfer', (e) => onTransfer(e.payload));
  api.listen('transfers', (e) => setTransfers(e.payload));
  api.listen('typing', (e) => onTyping(e.payload));
  api.listen('my-status', (e) => { state.myStatus = e.payload.status; renderMyStatus(); officeSyncPeople(); });
  api.listen('seat-request', (e) => onSeatRequest(e.payload));
  api.listen('seat-reply', (e) => onSeatReply(e.payload));
  api.listen('poll-new', (e) => onPollNew(e.payload));
  api.listen('chat-remove', (e) => onChatRemove(e.payload));
  api.listen('quick-send', () => openPalette());
  api.listen('quick-shot', () => startShot(null));
  api.listen('phone', (e) => onPhone(e.payload));
  api.listen('screen-offer', (e) => onScreenOffer(e.payload));
  api.listen('screen-end', (e) => onScreenEnd(e.payload));
  api.listen('screen-sharing', (e) => onScreenSharing(e.payload));
  // Karşı taraf gönderimi elle onayladı.
  api.listen('accepted', (e) => toast(`${e.payload.peerName} kabul etti · "${e.payload.title}" gönderiliyor`, { type: 'success' }));
  // Gezgin'de sağ tık → "Nearby ile gönder".
  api.listen('send-request', () => takePendingSend());
  takePendingSend();

  // IP değişikliklerini (Wi-Fi ↔ ethernet) yakala.
  setInterval(async () => { await refreshSnapshot().catch(() => {}); renderMe(); }, 15000);

  if (!state.settings.onboarded) showWelcome();
}

document.addEventListener('contextmenu', (e) => { if (!e.target.closest('input')) e.preventDefault(); });
// PIN tanımlıysa uygulama kilitli açılır; veriler kilit açılınca yüklenir.
(async () => {
  // Gelen dosya istekleri kilit açılmadan da dinlenir: uygulama kilitli açılsa bile istek
  // kaybolmaz (pencere kilit ekranının arkasında bekler, kilit açılınca görünür).
  api.listen('incoming', (e) => onIncoming(e.payload));
  api.listen('incoming-closed', (e) => onIncomingClosed(e.payload));
  state.lock = await api.invoke('lock_state').catch(() => ({ hasPin: false, locked: false, retryAfter: 0 }));
  if (state.lock.locked) {
    showLock();
    if (state.lock.retryAfter > 0) waitRetry(state.lock.retryAfter);
    return;
  }
  await init();
})().catch((e) => toast(`Başlatılamadı: ${e}`, { type: 'error', timeout: 15000 }));

// ───────────────────────────── Tarayıcı önizlemesi ─────────────────────────────

function createPreviewApi() {
  const now = Date.now();
  const listeners = {};
  const fp = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const snap = {
    device: { id: 'me', name: 'NUR-PC', port: 47317, fingerprint: fp, os: 'windows' },
    ips: ['192.168.1.107'],
    settings: { deviceName: 'Nur', downloadDir: 'C:\\Users\\Nur\\Downloads\\Nearby', closeToTray: true, trusted: [{ fingerprint: fp, name: 'Ahmet' }], manualPeers: [], onboarded: true },
    peers: [
      { id: 'p1', name: 'Ahmet', ip: '192.168.1.21', port: 47317, os: 'windows', fingerprint: fp, trusted: true, manualAddr: null },
      { id: 'p2', name: 'Elif (Tasarım)', ip: '192.168.1.34', port: 47317, os: 'macos', fingerprint: 'ff' + fp.slice(2), trusted: false, manualAddr: null },
      { id: 'p3', name: 'Render-Sunucu', ip: '192.168.1.50', port: 47317, os: 'linux', fingerprint: 'ee' + fp.slice(2), trusted: false, manualAddr: '192.168.1.50' },
    ],
    transfers: [
      { id: 't3', direction: 'send', peerId: 'p3', peerName: 'Render-Sunucu', title: '3 öğe', fileCount: 3, total: 5e6, done: 0, speed: 0, status: 'waiting', createdAt: now - 3000 },
      { id: 't1', direction: 'send', peerId: 'p1', peerName: 'Ahmet', title: 'Proje_Final', fileCount: 128, total: 2.4e9, done: 1.62e9, speed: 98e6, status: 'active', resumable: true, createdAt: now - 20000, currentFile: 'Proje_Final/assets/scene.fbx' },
      { id: 't8', direction: 'send', peerId: 'p2', peerName: 'Elif (Tasarım)', title: 'Çekim_RAW', fileCount: 412, total: 38e9, done: 9.1e9, speed: 0, status: 'paused', resumable: true, createdAt: now - 40000, finishedAt: now - 30000, sources: ['E:\\Çekim_RAW'] },
      { id: 't2', direction: 'receive', peerId: 'p2', peerName: 'Elif (Tasarım)', title: 'logo-v3.psd', fileCount: 1, total: 84e6, done: 84e6, speed: 0, status: 'done', createdAt: now - 90000, finishedAt: now - 88000, savePath: 'C:\\x' },
      { id: 't4', direction: 'send', peerId: 'p2', peerName: 'Elif (Tasarım)', title: 'sunum.pptx', fileCount: 1, total: 12e6, done: 0, speed: 0, status: 'declined', createdAt: now - 300000, finishedAt: now - 290000, sources: ['C:\\x\\sunum.pptx'] },
      { id: 't5', direction: 'send', peerId: 'p1', peerName: 'Ahmet', title: 'Render_4K.mov', fileCount: 1, total: 18e9, done: 11.2e9, speed: 0, status: 'waiting', error: 'Bağlantı koptu · yeniden bağlanılıyor (2/6)', createdAt: now - 600000, sources: ['D:\\Render_4K.mov'] },
      { id: 't6', direction: 'receive', peerId: 'p1', peerName: 'Ahmet', title: 'Arşiv 2025', fileCount: 3120, total: 6.4e9, done: 6.4e9, speed: 0, status: 'done', resumed: true, createdAt: now - 2 * 86400e3, finishedAt: now - 2 * 86400e3 + 600e3, savePath: 'C:\\y' },
      { id: 't9', direction: 'receive', peerId: 'p2', peerName: 'Elif (Tasarım)', title: 'afis-taslak.png', fileCount: 1, total: 2.4e6, done: 2.4e6, speed: 0, status: 'done', createdAt: now - 26e3, finishedAt: now - 25e3, savePath: 'C:\a.png' },
      { id: 't10', direction: 'send', peerId: 'p2', peerName: 'Elif (Tasarım)', title: 'tatil-panorama.jpg', fileCount: 1, total: 5.1e6, done: 2.2e6, speed: 41e6, status: 'active', createdAt: now - 21e3, sources: ['C:\b.jpg'] },
      { id: 't11', direction: 'receive', peerId: 'p2', peerName: 'Elif (Tasarım)', title: 'ekran.png', fileCount: 1, total: 900e3, done: 300e3, speed: 12e6, status: 'active', createdAt: now - 16e3 },
      { id: 't7', direction: 'send', peerId: 'p3', peerName: 'Render-Sunucu', title: 'sahne.blend', fileCount: 1, total: 2.1e9, done: 0.9e9, speed: 0, status: 'failed', error: 'Bağlantı koptu', createdAt: now - 26 * 3600e3, finishedAt: now - 26 * 3600e3 + 90e3, sources: ['D:\\sahne.blend'] },
    ],
  };
  // Önizleme: kapalı kişiler ve favoriler görünsün diye örnek kayıtlar.
  if (!localStorage.getItem('ff-known-peers')) {
    const off = (c) => c.repeat(64);
    localStorage.setItem('ff-known-peers', JSON.stringify({
      [off('c')]: { name: 'Hakan', os: 'windows', version: '1.12.0', ip: '192.168.1.132', lastSeen: now - 40 * 60e3 },
      [off('d')]: { name: 'Zeynep (Muhasebe)', os: 'windows', version: '1.12.0', ip: '192.168.1.77', lastSeen: now - 26 * 3600e3 },
    }));
    localStorage.setItem('ff-interact', JSON.stringify({ [snap.peers[1].fingerprint]: { n: 9, at: now }, [off('c')]: { n: 6, at: now } }));
  }
  const fp2 = snap.peers[1].fingerprint;
  const fp1 = snap.peers[0].fingerprint;
  const history = {
    [fp2]: [
      { id: 'h1', outgoing: false, text: 'Selam! Dünkü sunumun son halini atabilir misin?', at: now - 26 * 3600e3, status: 'received' },
      { id: 'h2', outgoing: true, text: 'Tabii, birazdan gönderiyorum.', at: now - 26 * 3600e3 + 60e3, status: 'sent' },
      { id: 'h3', outgoing: false, text: 'Logo dosyaları geldi, teşekkürler 🙏\nRenkleri de kontrol ettim, sorun yok.', at: now - 25 * 60e3, status: 'received' },
      { id: 'h4', outgoing: true, text: 'Süper. Akşam konuşuruz.', at: now - 24 * 60e3, status: 'sent' },
      { id: 'h5', outgoing: true, text: 'Bir de font klasörünü unutma lütfen', at: now - 2 * 60e3, status: 'failed', error: 'Bağlantı koptu' },
      { id: 'h6', outgoing: false, text: '<b>bu HTML olarak yorumlanmamalı</b> <img src=x onerror=alert(1)>', at: now - 60e3, status: 'received' },
      { id: 'f-t2', outgoing: false, text: '📎 logo-v3.psd', at: now - 50e3, status: 'received', file: { title: 'logo-v3.psd', count: 1, total: 84e6, transfers: [{ to: 'me', id: 't2' }] } },
      { id: 'f-t8', outgoing: true, text: '📎 Çekim_RAW', at: now - 40e3, status: 'sent', file: { title: 'Çekim_RAW', count: 412, total: 38e9, transfers: [{ to: 'x', id: 't8' }] } },
      { id: 'f-t4', outgoing: true, text: '📎 sunum.pptx', at: now - 30e3, status: 'sent', file: { title: 'sunum.pptx', count: 1, total: 12e6, transfers: [{ to: 'x', id: 't4' }] } },
      { id: 'f-t9', outgoing: false, text: '📎 afis-taslak.png', at: now - 25e3, status: 'received', file: { title: 'afis-taslak.png', count: 1, total: 2.4e6, transfers: [{ to: 'me', id: 't9' }] } },
      { id: 'f-t10', outgoing: true, text: '📎 tatil-panorama.jpg', at: now - 20e3, status: 'sent', file: { title: 'tatil-panorama.jpg', count: 1, total: 5.1e6, transfers: [{ to: 'x', id: 't10' }] } },
      { id: 'f-t11', outgoing: false, text: '📎 ekran.png', at: now - 15e3, status: 'received', file: { title: 'ekran.png', count: 1, total: 900e3, transfers: [{ to: 'me', id: 't11' }] } },
      { id: 'h7', outgoing: false, text: 'Şuna bakın 😂 https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s', at: now - 10e3, status: 'received' },
    ],
  };
  snap.conversations = [
    { fingerprint: fp2, name: 'Elif (Tasarım)', unread: 2, last: history[fp2].at(-1) },
    { fingerprint: fp1, name: 'Ahmet', unread: 0, last: { id: 'a1', outgoing: true, text: 'Proje dosyalarını gönderdim', at: now - 3 * 3600e3, status: 'sent' } },
    { fingerprint: 'cc' + fp.slice(2), name: 'Mehmet (İzinde)', unread: 0, last: { id: 'b1', outgoing: false, text: 'Pazartesi görüşürüz', at: now - 5 * 86400e3, status: 'received' } },
  ];
  // Örnek grup (bu cihaz yönetici). Önizlemede cihazın kendi parmak izi diğerlerinden farklı olmalı.
  snap.device.fingerprint = 'dd' + fp.slice(2);
  const me = snap.device.fingerprint;
  const fpM = 'cc' + fp.slice(2);
  const gkey = 'g:grp-1';
  const group = {
    id: 'grp-1', name: 'Proje Ekibi', admin: me, rev: 2, deleted: false,
    members: [{ fingerprint: me, name: 'Nur' }, { fingerprint: fp1, name: 'Ahmet' }, { fingerprint: fp2, name: 'Elif (Tasarım)' }, { fingerprint: fpM, name: 'Mehmet (İzinde)' }],
  };
  history[gkey] = [
    { id: 'g0', system: true, text: 'Grubu oluşturdunuz', at: now - 50 * 60e3 },
    { id: 'g1', outgoing: false, sender: fp1, senderName: 'Ahmet', text: 'Build bu akşam hazır olur mu?', at: now - 40 * 60e3, status: 'received' },
    { id: 'g2', outgoing: false, sender: fp2, senderName: 'Elif (Tasarım)', text: 'Arayüz görselleri tamam, klasörü gönderdim.', at: now - 38 * 60e3, status: 'received' },
    { id: 'g3', outgoing: false, sender: fp2, senderName: 'Elif (Tasarım)', text: 'Bir de ikonlar var, onları yarın atarım.', at: now - 37 * 60e3, status: 'received' },
    { id: 'g4', system: true, text: 'Mehmet (İzinde) gruba eklendi', at: now - 30 * 60e3 },
    { id: 'g5', outgoing: true, text: 'Evet, 18:00 gibi paylaşırım 👍', at: now - 20 * 60e3, status: 'sending', recipients: 3, pending: [fpM] },
    { id: 'g6', outgoing: false, sender: fp1, senderName: 'Ahmet', text: 'Süper, teşekkürler', at: now - 5 * 60e3, status: 'received' },
    { id: 'g7', outgoing: true, text: '📎 Toplantı notları', at: now - 3 * 60e3, status: 'sending', recipients: 3, pending: [fpM], file: { title: 'Toplantı notları', count: 6, total: 4.2e6, transfers: [{ to: fp1, id: 't2' }, { to: fp2, id: 't3' }] } },
  ];
  snap.conversations.unshift({ fingerprint: gkey, name: 'Proje Ekibi', unread: 1, last: history[gkey].at(-1), group, left: false });

  // Örnek profil resimleri (önizleme için tuvalde çizilir).
  const mockPhoto = (h1, h2) => {
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 96, 96);
    g.addColorStop(0, `hsl(${h1} 70% 60%)`);
    g.addColorStop(1, `hsl(${h2} 70% 40%)`);
    x.fillStyle = g; x.fillRect(0, 0, 96, 96);
    x.fillStyle = 'rgba(255,255,255,.85)';
    x.beginPath(); x.arc(48, 38, 17, 0, Math.PI * 2); x.fill();
    x.beginPath(); x.ellipse(48, 92, 32, 26, 0, 0, Math.PI * 2); x.fill();
    return c.toDataURL('image/jpeg', 0.9);
  };
  snap.avatars = { [fp2]: mockPhoto(20, 340), [me]: mockPhoto(200, 260) };

  // Örnek ortak klasörler: biri bizim (açık), biri Ahmet'in (şifreli, kilidi açılmamış).
  const shareFilesMock = {
    sh1: [
      { path: 'Sunum/Final_v4.pptx', size: 18.2e6, mtime: now - 4 * 60e3, author: fp2, authorName: 'Elif (Tasarım)' },
      { path: 'Bütçe 2026.xlsx', size: 410e3, mtime: now - 50 * 60e3, author: me, authorName: 'Siz' },
      { path: 'Görseller/logo.png', size: 1.3e6, mtime: now - 3 * 3600e3, author: fp1, authorName: 'Ahmet' },
      { path: 'Görseller/arka-plan.jpg', size: 4.8e6, mtime: now - 26 * 3600e3, author: fp2, authorName: 'Elif (Tasarım)' },
      { path: 'Notlar.txt', size: 3.1e3, mtime: now - 4 * 86400e3, author: me, authorName: 'Siz' },
      { path: 'Görseller/Kampanya/Kasım/afis-final.psd', size: 86e6, mtime: now - 2 * 3600e3, author: fp2, authorName: 'Elif (Tasarım)' },
      { path: 'Görseller/Kampanya', size: 0, mtime: 0, author: fp2, authorName: 'Elif (Tasarım)', dir: true },
      { path: 'Arşiv 2025', size: 0, mtime: 0, author: me, authorName: 'Siz', dir: true },
    ].map((f) => ({ ...f, fullPath: `C:\\Ortak\\${f.path}` })),
  };
  snap.shares = [
    { id: 'sh1', name: 'Proje Dosyaları', admin: me, members: [{ fingerprint: me, name: 'Nur' }, { fingerprint: fp1, name: 'Ahmet' }, { fingerprint: fp2, name: 'Elif (Tasarım)' }],
      protected: false, canAccess: true, left: false, deleted: false, dir: 'C:\\Users\\Nur\\Downloads\\Nearby\\Ortak\\Proje Dosyaları', fileCount: 5, totalSize: 24.7e6, syncing: 2 },
    { id: 'sh2', name: 'Muhasebe', admin: fp1, members: [{ fingerprint: fp1, name: 'Ahmet' }, { fingerprint: me, name: 'Nur' }],
      protected: true, canAccess: false, left: false, deleted: false, dir: 'C:\\Users\\Nur\\Downloads\\Nearby\\Ortak\\Muhasebe', fileCount: 0, totalSize: 0, syncing: 0 },
  ];

  // Örnek oylamalar: biri bizim (açık), biri Ahmet'in (oyumuz bekleniyor), biri sonuçlanmış.
  const voters = [{ fingerprint: me, name: 'Nur' }, { fingerprint: fp1, name: 'Ahmet' }, { fingerprint: fp2, name: 'Elif (Tasarım)' }, { fingerprint: fpM, name: 'Mehmet (İzinde)' }];
  snap.polls = [
    { id: 'pl2', owner: fp1, ownerName: 'Ahmet', question: 'Ekip yemeği hangi gün olsun?', options: ['Perşembe', 'Cuma', 'Gelecek hafta'],
      voters, anonymous: false, closed: false, rev: 3, createdAt: now - 15 * 60e3, counts: [1, 1, 0], voted: [fp1, fp2],
      ballots: [{ fingerprint: fp1, option: 0 }, { fingerprint: fp2, option: 1 }], myVote: null, votePending: false, canVote: true, isOwner: false, seen: false },
    { id: 'pl1', owner: me, ownerName: 'Nur', question: 'Yeni logo için hangi renk?', options: ['Mor', 'Turkuaz', 'Turuncu'],
      voters, anonymous: true, closed: false, rev: 5, createdAt: now - 2 * 3600e3, counts: [2, 1, 0], voted: [me, fp1, fp2],
      ballots: [], myVote: 0, votePending: false, canVote: true, isOwner: true, seen: true },
    { id: 'pl0', owner: fp2, ownerName: 'Elif (Tasarım)', question: 'Hafta sonu pikniğe gidelim mi?', options: ['Evet', 'Hayır'],
      voters: voters.slice(0, 3), anonymous: false, closed: true, rev: 9, createdAt: now - 3 * 86400e3, counts: [2, 1], voted: [me, fp1, fp2],
      ballots: [{ fingerprint: me, option: 0 }, { fingerprint: fp1, option: 1 }, { fingerprint: fp2, option: 0 }], myVote: 0, votePending: false, canVote: false, isOwner: false, seen: true },
  ];
  const tallyMock = (p) => {
    p.counts = p.options.map((_, i) => p.ballots.filter((b) => b.option === i).length);
    p.voted = p.ballots.map((b) => b.fingerprint);
  };

  snap.update = location.hash.includes('update')
    ? { current: '1.2.0', platform: 'windows-x64', ready: '1.2.1', available: '1.2.1', source: null, latest: '1.2.1', serving: ['windows-x64@1.2.1'], offer: null, snoozed: false, online: true }
    : location.hash.includes('offer')
      ? { current: '1.2.0', platform: 'windows-x64', ready: null, available: '1.2.1', source: 'Ayşe', latest: '1.2.1', serving: [], offer: { fromFp: 'x', fromName: 'Ayşe', version: '1.2.1' }, snoozed: false, online: true }
      : { current: '1.2.0', platform: 'windows-x64', ready: null, available: null, latest: '1.2.0', serving: [], offer: null, snoozed: false, online: true };
  snap.peers[0].version = '1.2.0';
  snap.peers[1].version = '1.1.0';
  snap.peers[1].plat = 'windows-x64';
  snap.peers[0].status = 'focus';
  snap.peers[2].status = 'busy';
  // 3B görünüm önizlemesi: çizimdeki gibi alt sağ köşe bizim; Mehmet çevrimdışı ama koltuğu biliniyor.
  snap.settings.seat = 7;
  snap.peers[0].seat = 2;
  snap.peers[1].seat = 5;
  try {
    localStorage.setItem('ff.office.known', JSON.stringify({ [fpM]: { name: 'Mehmet (İzinde)', seat: 3, at: Date.now() } }));
  } catch { /* önizleme */ }
  const emit = (ev, payload) => (listeners[ev] || []).forEach((cb) => cb({ payload }));
  // Önizlemede olay tetiklemek için: __preview.emit('peers', [...])
  window.__preview = { emit, snap };
  // 3B görünüm gösterimi: mesajlar, yazıyor ve dosya aktarımı sırayla oynatılır.
  window.officeDemo = function officeDemo() {
    const p = snap.peers;
    const at = (ms, f) => setTimeout(f, ms);
    const msg = (from, text, key = from.fingerprint) => emit('chat', { fingerprint: key, name: from.name, unread: 1, incoming: true,
      message: { id: `d${Math.random()}`, outgoing: false, text, at: Date.now(), status: 'received', sender: key.startsWith('g:') ? from.fingerprint : undefined, senderName: key.startsWith('g:') ? from.name : undefined } });
    at(300, () => emit('typing', { key: p[1].fingerprint, fingerprint: p[1].fingerprint, name: p[1].name }));
    at(2200, () => msg(p[1], 'Logo hazır mı?'));
    at(3500, () => emit('chat', { fingerprint: p[0].fingerprint, name: p[0].name, unread: 0, incoming: false, message: { id: `o${Date.now()}`, outgoing: true, text: 'Geliyorum', at: Date.now(), status: 'sent' } }));
    const tr = { id: 'demo-t', direction: 'send', peerId: p[1].id, peerName: p[1].name, title: 'Sunum_Final.pptx', fileCount: 1, total: 240e6, done: 0, speed: 0, status: 'waiting', createdAt: Date.now() };
    at(4500, () => emit('transfer', { ...tr }));
    let done = 0;
    at(6000, () => {
      const iv = setInterval(() => {
        done = Math.min(tr.total, done + 9e6);
        emit('transfer', { ...tr, status: done >= tr.total ? 'done' : 'active', done, speed: 90e6, finishedAt: done >= tr.total ? Date.now() : undefined });
        if (done >= tr.total) clearInterval(iv);
      }, 250);
    });
    at(7000, () => emit('chat', { fingerprint: 'g:grp-1', name: 'Proje Ekibi', unread: 1, incoming: true, message: { id: `dg${Date.now()}`, outgoing: false, text: 'Toplantı 15:00', at: Date.now(), status: 'received', sender: p[0].fingerprint, senderName: p[0].name } }));
    const tr2 = { id: 'demo-r', direction: 'receive', peerId: p[2].id, peerName: p[2].name, title: 'render_v2.mp4', fileCount: 1, total: 1.2e9, done: 0.3e9, speed: 110e6, status: 'active', createdAt: Date.now() };
    at(8000, () => emit('transfer', tr2));
  };
  setTimeout(() => {
    if (location.hash.includes('chat')) document.querySelector('.peer[data-id="p2"] [data-act="chat"]')?.click();
    if (location.hash.includes('group')) openChat(gkey);
    if (location.hash.includes('share')) { setTab('shares'); openShare('sh1'); }
    if (location.hash.includes('locked')) { setTab('shares'); openShare('sh2'); }
    if (location.hash.includes('poll')) openPoll(location.hash.includes('poll-closed') ? 'pl0' : 'pl2');
    if (location.hash.includes('palette')) openPalette();
    if (location.hash.includes('phone')) openPhone();
    if (location.hash.includes('shot')) startShot(null);
    if (location.hash.includes('screen')) { emit('screen-offer', { session: 'v1', fingerprint: fp2, name: 'Elif (Tasarım)' }); }
    if (location.hash.includes('office')) openOffice().then(() => { if (location.hash.includes('office-demo')) officeDemo(); });
    if (location.hash.includes('batch')) {
      showBatch(['C:\\Projeler\\Sunum_v4.pptx', 'C:\\Projeler\\Marka Kiti', 'D:\\Render\\final_cut.mp4'], ['p1', 'p2']);
    }
    if (!location.hash.includes('incoming')) return;
    (listeners.incoming || []).forEach((cb) => cb({ payload: {
      requestId: 'r1', device: snap.peers[1], ip: '192.168.1.34', title: 'Marka Kiti', fileCount: 14, total: 356e6,
      files: [{ path: 'Marka Kiti/logo.ai', size: 12e6 }, { path: 'Marka Kiti/renkler.pdf', size: 2e6 }, { path: 'Marka Kiti/fontlar/Inter.zip', size: 340e6 }],
    } }));
  }, 400);
  return {
    invoke: async (cmd, args = {}) => {
      if (cmd === 'get_snapshot') return location.hash.includes('empty') ? { ...snap, peers: [], transfers: [], conversations: [] } : { ...snap };
      if (cmd === 'chat_history') return structuredClone(history[args.fingerprint] || []);
      if (cmd === 'chat_image') {
        // Örnek resim: mesaja göre farklı boyut/renkte çizilir.
        const spec = { 'f-t9': [1080, 1350, 280], 'f-t10': [3200, 1200, 170], 'f-t11': [1600, 1000, 20] }[args.id];
        if (!spec) throw 'Dosya artık yok';
        const [w, h, hueA] = spec;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const x = c.getContext('2d');
        const g = x.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, `hsl(${hueA} 70% 55%)`);
        g.addColorStop(1, `hsl(${hueA + 60} 70% 30%)`);
        x.fillStyle = g; x.fillRect(0, 0, w, h);
        x.fillStyle = 'rgba(255,255,255,.85)';
        x.font = `bold ${Math.round(h / 9)}px sans-serif`;
        x.textAlign = 'center';
        x.fillText(`${w} × ${h}`, w / 2, h / 2);
        for (let i = 0; i < 40; i++) {
          x.fillStyle = `rgba(255,255,255,${0.05 + (i % 5) * 0.03})`;
          x.beginPath(); x.arc((i * 997) % w, (i * 577) % h, 20 + (i % 7) * 18, 0, Math.PI * 2); x.fill();
        }
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        return blob.arrayBuffer();
      }
      if (cmd === 'chat_image_open') return null;
      if (cmd === 'share_files') return structuredClone(shareFilesMock[args.id] || []);
      if (cmd === 'share_mkdir' || cmd === 'share_rename' || cmd === 'share_remove_path') {
        const list = (shareFilesMock[args.id] ||= []);
        const full = (p) => `C:\\Ortak\\${p.replaceAll('/', '\\')}`;
        if (cmd === 'share_mkdir') {
          const rel = args.parent ? `${args.parent}/${args.name}` : args.name;
          if (list.some((f) => f.path.toLowerCase() === rel.toLowerCase())) throw 'Bu adda bir klasör ya da dosya zaten var';
          list.push({ path: rel, size: 0, mtime: Date.now(), author: me, authorName: 'Siz', fullPath: full(rel), dir: true });
          return rel;
        }
        const parent = args.path.includes('/') ? args.path.slice(0, args.path.lastIndexOf('/')) : '';
        const to = cmd === 'share_rename' ? (parent ? `${parent}/${args.name}` : args.name) : null;
        shareFilesMock[args.id] = list.flatMap((f) => {
          const under = f.path === args.path || f.path.startsWith(`${args.path}/`);
          if (!under) return [f];
          if (!to) return [];
          const p = to + f.path.slice(args.path.length);
          return [{ ...f, path: p, fullPath: full(p) }];
        });
        return to;
      }
      if (cmd === 'share_unlock') {
        if (args.password !== '1234') throw 'Şifre yanlış';
        const s = snap.shares.find((x) => x.id === args.id);
        s.canAccess = true;
        setTimeout(() => emit('shares', structuredClone(snap.shares)), 50);
        return null;
      }
      if (cmd === 'share_create') {
        const s = { id: `sh${Date.now()}`, name: args.name.trim(), admin: me, members: [{ fingerprint: me, name: 'Nur' }],
          protected: !!args.password, canAccess: true, left: false, deleted: false, dir: `C:\\Ortak\\${args.name}`, fileCount: 0, totalSize: 0, syncing: 0 };
        snap.shares.push(s);
        setTimeout(() => emit('shares', structuredClone(snap.shares)), 50);
        return s;
      }
      if (cmd === 'set_avatar') return null;
      if (cmd === 'feedback_meta') return { publisher: location.hash.includes('admin'), system: 'Windows · x86_64' };
      if (cmd.startsWith('feedback_')) {
        snap.feedback ||= [
          { id: 'fb1', author: fp2, authorName: 'Elif (Tasarım)', kind: 'idea', text: 'Sohbette önemli mesajları sabitleyebilsek çok iyi olur; toplantı linkleri hep kayboluyor.', createdAt: now - 50 * 60e3, appVersion: '1.13.1', mine: false, delivered: 0, voters: [fp1, fpM, me], myVote: true, status: 'done', statusVersion: '1.14.0' },
          { id: 'fb2', author: fp1, authorName: 'Ahmet', kind: 'bug', text: 'Büyük klasör gönderirken ilerleme çubuğu %99\'da birkaç saniye takılı kalıyor, sonra bitiyor.', createdAt: now - 5 * 3600e3, appVersion: '1.13.1', system: 'Windows · x86_64', mine: false, delivered: 0, voters: [fp2], myVote: false, status: 'doing', statusVersion: '' },
          { id: 'fb3', author: me, authorName: 'Nur', kind: 'idea', text: '3B görünümde oda rezervasyonu olsun.', createdAt: now - 2 * 86400e3, appVersion: '1.13.0', mine: true, delivered: 4, voters: [fp1, fp2], myVote: false, status: 'planned', statusVersion: '' },
        ];
        const later = (ms = 30) => setTimeout(() => emit('feedback', structuredClone(snap.feedback)), ms);
        const find = () => { const f = snap.feedback.find((x) => x.id === args.id); if (!f) throw 'Kayıt bulunamadı'; return f; };
        if (cmd === 'feedback_create') {
          const f = { id: `fb${Date.now()}`, author: me, authorName: 'Nur', kind: args.kind, text: args.text.trim(), createdAt: Date.now(), appVersion: '1.14.0',
            system: args.includeSystem ? 'Windows · x86_64' : undefined, mine: true, delivered: 0, voters: [], myVote: false, status: '', statusVersion: '' };
          snap.feedback.unshift(f);
          setTimeout(() => { f.delivered = 3; emit('feedback', structuredClone(snap.feedback)); }, 1500);
          return structuredClone(f);
        }
        if (cmd === 'feedback_delete') {
          snap.feedback = snap.feedback.filter((x) => x.id !== args.id);
          later();
          return null;
        }
        if (cmd === 'feedback_vote') {
          const f = find();
          if (f.mine) throw 'Kendi önerinize oy veremezsiniz';
          f.voters = f.voters.filter((v) => v !== me);
          if (args.on) f.voters.push(me);
          f.myVote = !!args.on;
          later();
          return null;
        }
        if (cmd === 'feedback_set_status') {
          if (!location.hash.includes('admin')) throw 'Yalnızca yayıncı durum verebilir';
          const f = find();
          Object.assign(f, { status: args.status, statusVersion: args.status === 'done' ? (args.version || '') : '' });
          later();
          return null;
        }
        return structuredClone(snap.feedback);
      }
      if (cmd === 'recap') {
        // Önizleme: haftalık ya da yıllık örnek özet (#bos ile boş özet).
        const week = args.to - args.from < 20 * 86400e3;
        const k = week ? 1 / 40 : 1;
        if (location.hash.includes('bos')) {
          return { from: args.from, to: args.to, sentBytes: 0, recvBytes: 0, sentFiles: 0, recvFiles: 0, transfers: 0, biggest: null, fastest: null, people: [], peopleCount: 0, topGroup: null,
            hours: Array(24).fill(0), weekdays: Array(7).fill(0), activeDays: 0, streak: 0, messagesSent: 0, messagesRecv: 0, emojis: [], prevBytes: 0, prevMessages: 0, prevTransfers: 0 };
        }
        const hours = [0, 0, 0, 0, 0, 0, 1, 4, 18, 42, 61, 55, 30, 38, 66, 92, 74, 51, 22, 9, 6, 3, 1, 0].map((v) => Math.round(v * (week ? 0.3 : 6)));
        return {
          from: args.from, to: args.to,
          sentBytes: 214.6e9 * k, recvBytes: 128.2e9 * k, sentFiles: Math.round(18340 * k), recvFiles: Math.round(9120 * k), transfers: Math.round(1284 * k),
          biggest: { at: now, out: true, bytes: 38.4e9, files: 412, peer: fp2, name: 'Elif (Tasarım)', speed: 104e6, title: 'Çekim_RAW' },
          fastest: { at: now, out: false, bytes: 6.2e9, files: 1, peer: fp1, name: 'Ahmet', speed: 112.4 * 1048576, title: 'final_cut.mp4' },
          people: [
            { fp: fp2, name: 'Elif (Tasarım)', bytes: 96e9 * k, transfers: Math.round(412 * k) || 3, messages: Math.round(1830 * k) || 12 },
            { fp: fp1, name: 'Ahmet', bytes: 71e9 * k, transfers: Math.round(305 * k) || 2, messages: Math.round(940 * k) || 8 },
            { fp: fpM, name: 'Mehmet (İzinde)', bytes: 22e9 * k, transfers: Math.round(120 * k) || 1, messages: Math.round(410 * k) || 3 },
            { fp: 'ee' + fp.slice(2), name: 'Render-Sunucu', bytes: 80e9 * k, transfers: Math.round(96 * k) || 1, messages: 0 },
            { fp: 'ff' + fp.slice(2), name: 'Hakan', bytes: 4e9 * k, transfers: Math.round(40 * k) || 1, messages: Math.round(120 * k) || 1 },
          ],
          peopleCount: week ? 6 : 14,
          topGroup: { key: gkey, name: 'Proje Ekibi', messages: Math.round(2210 * k) || 9 },
          hours, weekdays: week ? [12, 19, 9, 14, 21, 2, 0] : [880, 1140, 960, 1010, 990, 80, 30],
          activeDays: week ? 5 : 231, streak: week ? 5 : 19,
          messagesSent: Math.round(4870 * k), messagesRecv: Math.round(6120 * k),
          emojis: [['😂', Math.round(312 * k) || 4], ['👍', Math.round(280 * k) || 3], ['🔥', Math.round(141 * k) || 2], ['🙏', 90], ['🚀', 61]],
          prevBytes: 6.1e9, prevMessages: 98, prevTransfers: 24,
        };
      }
      if (cmd === 'chat_pin') {
        const m = (history[args.key] || []).find((x) => x.id === args.id);
        if (!m || m.system || m.deleted) throw 'Bu mesaj sabitlenemez';
        if (args.on && !m.pinned && history[args.key].filter((x) => x.pinned).length >= 10) throw 'En fazla 10 mesaj sabitlenebilir';
        Object.assign(m, args.on ? { pinned: true, pinnedBy: 'Nur' } : { pinned: false, pinnedBy: undefined });
        const conv = snap.conversations.find((c) => c.fingerprint === args.key);
        setTimeout(() => emit('chat', { fingerprint: args.key, name: conv?.name || '', unread: 0, incoming: false, message: structuredClone(m) }), 20);
        return structuredClone(m);
      }
      if (cmd === 'chat_search') {
        const q = (args.query || '').trim().toLocaleLowerCase('tr');
        if (q.length < 2) return [];
        const nameOf = (key) => snap.conversations.find((c) => c.fingerprint === key)?.name
          || (key === gkey ? group.name : 'Sohbet');
        const hits = [];
        for (const [key, list] of Object.entries(history)) {
          for (const m of list) {
            if (m.system || m.deleted) continue;
            const text = m.file ? m.file.title : (m.text || '');
            const at = text.toLocaleLowerCase('tr').indexOf(q);
            if (at < 0) continue;
            const from = Math.max(0, at - 30);
            const to = at + q.length + 60;
            const snippet = (from ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '');
            hits.push({ key, name: nameOf(key), group: key.startsWith('g:'), id: m.id, snippet, at: m.at, outgoing: !!m.outgoing, senderName: m.senderName, file: !!m.file });
          }
        }
        return hits.sort((a, b) => b.at - a.at).slice(0, 80);
      }
      if (cmd === 'poll_vote') {
        const p = snap.polls.find((x) => x.id === args.id);
        p.ballots = p.ballots.filter((b) => b.fingerprint !== me).concat([{ fingerprint: me, option: args.option }]);
        tallyMock(p);
        p.myVote = args.option;
        if (p.anonymous) p.ballots = p.ballots; // önizleme: gizli oylamada da yerel sayım
        setTimeout(() => emit('polls', structuredClone(snap.polls)), 30);
        return null;
      }
      if (cmd === 'poll_close') {
        const p = snap.polls.find((x) => x.id === args.id);
        p.closed = true; p.canVote = false;
        setTimeout(() => emit('polls', structuredClone(snap.polls)), 30);
        return null;
      }
      if (cmd === 'poll_create') {
        const p = { id: `pl${Date.now()}`, owner: me, ownerName: 'Nur', question: args.question, options: args.options,
          voters: [...(args.includeMe ? [{ fingerprint: me, name: 'Nur' }] : []), ...args.voters.map((f) => ({ fingerprint: f, name: snap.peers.find((x) => x.fingerprint === f)?.name || 'Kişi' }))],
          anonymous: args.anonymous, closed: false, rev: 1, createdAt: Date.now(), counts: args.options.map(() => 0), voted: [], ballots: [],
          myVote: null, votePending: false, canVote: args.includeMe, isOwner: true, seen: true };
        snap.polls.unshift(p);
        return structuredClone(p);
      }
      if (cmd === 'poll_remove') {
        snap.polls = snap.polls.filter((x) => x.id !== args.id);
        setTimeout(() => emit('polls', structuredClone(snap.polls)), 30);
        return null;
      }
      if (cmd === 'send_paths') {
        // Önizleme: her kişiye giden aktarım ~2,5 sn'de ilerleyip "teslim edildi" olur.
        for (const pid of args.peerIds || []) {
          const peer = snap.peers.find((p) => p.id === pid);
          const title = String(args.paths?.[0] || 'dosya.pdf').split(/[\\/]/).pop();
          const t = { id: `sim${Math.random().toString(36).slice(2)}`, direction: 'send', peerId: pid, peerName: peer?.name || 'Kişi', title, fileCount: 1, total: 48e6, done: 0, speed: 0, status: 'active', createdAt: Date.now() };
          [0.25, 0.6, 0.9].forEach((f, k) => setTimeout(() => emit('transfer', { ...t, done: t.total * f, speed: 92e6 }), 400 + k * 700));
          setTimeout(() => emit('transfer', { ...t, done: t.total, status: 'done', finishedAt: Date.now() }), 2600);
        }
        return args.peerIds;
      }
      if (cmd === 'chat_send') {
        const peer = snap.peers.find((p) => p.id === args.peerId);
        const msg = { id: `m${Date.now()}`, outgoing: true, text: args.text.trim(), at: Date.now(), status: 'sending' };
        (history[peer.fingerprint] ||= []).push(msg);
        emit('chat', { fingerprint: peer.fingerprint, name: peer.name, unread: 0, incoming: false, message: msg });
        setTimeout(() => emit('chat', { fingerprint: peer.fingerprint, name: peer.name, unread: 0, incoming: false, message: { ...msg, status: 'sent' } }), 500);
        return msg;
      }
      if (cmd === 'group_send') {
        const g = snap.conversations.find((c) => c.fingerprint === args.key).group;
        const others = g.members.filter((m) => m.fingerprint !== me).map((m) => m.fingerprint);
        const msg = { id: `gm${Date.now()}`, outgoing: true, text: args.text.trim(), at: Date.now(), status: 'sending', recipients: others.length, pending: others };
        history[args.key].push(msg);
        emit('chat', { fingerprint: args.key, name: g.name, unread: 0, incoming: false, message: msg });
        setTimeout(() => emit('chat', { fingerprint: args.key, name: g.name, unread: 0, incoming: false, message: { ...msg, pending: [fpM] } }), 400);
        return msg;
      }
      if (cmd === 'group_create') {
        const g = { id: `grp-${Date.now()}`, name: args.name.trim(), admin: me, rev: 1, deleted: false,
          members: [{ fingerprint: me, name: 'Nur' }, ...args.members.map((f) => ({ fingerprint: f, name: snap.peers.find((p) => p.fingerprint === f)?.name || 'Kişi' }))] };
        const key = `g:${g.id}`;
        history[key] = [{ id: 's1', system: true, text: 'Grubu oluşturdunuz', at: Date.now() }];
        return { fingerprint: key, name: g.name, unread: 0, last: history[key][0], group: g, left: false };
      }
      if (cmd === 'group_edit') {
        const c = snap.conversations.find((x) => x.fingerprint === args.key);
        if (args.name) c.name = c.group.name = args.name;
        c.group.members = c.group.members.filter((m) => !args.remove.includes(m.fingerprint));
        args.add.forEach((f) => c.group.members.push({ fingerprint: f, name: snap.peers.find((p) => p.fingerprint === f)?.name || 'Kişi' }));
        return structuredClone(c);
      }
      if (cmd === 'group_leave') {
        const c = snap.conversations.find((x) => x.fingerprint === args.key);
        c.left = true; c.group.deleted = c.group.admin === me;
        emit('conversation', structuredClone(c));
        return null;
      }
      if (cmd === 'set_blocked') {
        snap.settings.blocked = args.blocked ? [...(snap.settings.blocked || []), { fingerprint: args.fingerprint, name: args.name }] : (snap.settings.blocked || []).filter((b) => b.fingerprint !== args.fingerprint);
        return snap.settings;
      }
      if (cmd === 'clear_finished') return snap.transfers.filter((t) => ['waiting', 'active'].includes(t.status));
      if (cmd === 'remove_transfer') return (snap.transfers = snap.transfers.filter((t) => t.id !== args.id));
      if (cmd === 'retry_transfer') return args.id;
      if (cmd === 'pause_transfer') return null;
      if (cmd === 'lock_state') return { hasPin: location.hash.includes('applock') || !!window.__pin, locked: location.hash.includes('applock') && !window.__unlocked, retryAfter: 0 };
      if (cmd === 'unlock_app') { if (args.pin !== '1234') throw 'PIN yanlış'; window.__unlocked = true; return null; }
      if (cmd === 'lock_app') { window.__unlocked = false; return null; }
      if (cmd === 'set_app_pin') { window.__pin = args.pin; return { hasPin: !!args.pin, locked: false, retryAfter: 0 }; }
      if (cmd === 'forget_pin' || cmd === 'send_typing') return null;
      if (cmd === 'take_pending_send') return location.hash.includes('sendto') ? ['C:\\Projeler\\Teklif.docx', 'C:\\Projeler\\Görseller'] : [];
      if (cmd === 'group_send_files') return null;
      if (cmd === 'send_clipboard') return { kind: 'image', count: args.peerIds.length };
      if (cmd === 'set_status') {
        snap.settings.status = args.status;
        snap.device.status = args.status;
        setTimeout(() => emit('my-status', { status: args.status, auto: false }), 20);
        return structuredClone(snap.settings);
      }
      if (['chat_react', 'chat_edit', 'chat_delete'].includes(cmd)) {
        const m = (history[args.key] || []).find((x) => x.id === args.id);
        if (!m) throw 'Mesaj bulunamadı';
        if (cmd === 'chat_react') {
          m.reactions = (m.reactions || []).filter((r) => r.fp !== me);
          if (args.emoji) m.reactions.push({ fp: me, emoji: args.emoji });
        }
        if (cmd === 'chat_edit') Object.assign(m, { text: args.text, edited: true });
        if (cmd === 'chat_delete') Object.assign(m, { text: '', deleted: true, reactions: [] });
        const conv = snap.conversations.find((c) => c.fingerprint === args.key);
        setTimeout(() => emit('chat', { fingerprint: args.key, name: conv?.name || '', unread: 0, incoming: false, message: structuredClone(m) }), 20);
        return structuredClone(m);
      }
      if (cmd === 'seat_request') {
        // Önizleme: istek gönderilince karşı taraf 1,5 sn sonra rastgele kabul/ret eder.
        const name = snap.peers.find((p) => p.fingerprint === args.fingerprint)?.name || 'Kişi';
        setTimeout(() => emit('seat-reply', { fingerprint: args.fingerprint, name, seat: args.seat, ok: Math.random() > 0.3 }), 1500);
        return null;
      }
      if (cmd === 'seat_reply') return null;
      if (cmd === 'chat_queue_files') {
        const name = args.paths[0].split(/[\\/]/).pop();
        const msg = { id: `q${Date.now()}`, outgoing: true, text: `📎 ${name}`, at: Date.now(), status: 'sending', pending: [args.fingerprint], recipients: 1,
          file: { title: name, count: 1, total: 1.2e6, transfers: [], sources: args.paths } };
        (history[args.fingerprint] ||= []).push(msg);
        setTimeout(() => emit('chat', { fingerprint: args.fingerprint, name: args.name, unread: 0, incoming: false, message: msg }), 20);
        return null;
      }
      if (cmd === 'phone_start') {
        const cells = Array.from({ length: 21 * 21 }, (_, i) => ((i * 7919) % 11 < 5 ? `<rect x="${i % 21}" y="${Math.floor(i / 21)}" width="1" height="1"/>` : '')).join('');
        return { url: 'http://192.168.1.107:51234/p/3f9c2a7be1d04c6a9b0e5d7f12ab34cd', offered: [],
          svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 25 25" width="240" height="240"><rect x="-2" y="-2" width="25" height="25" fill="#fff"/><g fill="#000">${cells}</g></svg>` };
      }
      if (cmd === 'phone_offer') return { offered: args.paths.map((p, i) => ({ i, name: p.split(/[\\/]/).pop(), size: 2.4e6 })), skipped: 0 };
      if (cmd === 'phone_unoffer') return { offered: [] };
      if (cmd === 'screen_share_start') {
        setTimeout(() => emit('screen-sharing', { active: true, session: 's1', viewers: [], invited: 1 }), 50);
        setTimeout(() => emit('screen-sharing', { active: true, session: 's1', viewers: ['Elif (Tasarım)'], invited: 1 }), 1500);
        return 's1';
      }
      if (cmd === 'screen_share_with') {
        const names = args.fingerprints.map((f) => snap.peers.find((p) => p.fingerprint === f)?.name || 'Kişi');
        setTimeout(() => emit('screen-sharing', { active: true, session: 's1', viewers: [], invited: names.length }), 50);
        setTimeout(() => emit('screen-sharing', { active: true, session: 's1', viewers: names, invited: names.length }), 1500);
        return 's1';
      }
      if (cmd === 'chat_send_to') {
        const msg = { id: `m${Date.now()}`, outgoing: true, text: args.text.trim(), at: Date.now(), status: 'sending', pending: [args.fingerprint] };
        (history[args.fingerprint] ||= []).push(msg);
        emit('chat', { fingerprint: args.fingerprint, name: args.name, unread: 0, incoming: false, message: msg });
        return msg;
      }
      if (cmd === 'screen_share_stop') { setTimeout(() => emit('screen-sharing', { active: false }), 20); return null; }
      if (cmd === 'screen_clip') {
        const c = document.createElement('canvas');
        c.width = 1200; c.height = 700;
        const x = c.getContext('2d');
        x.fillStyle = '#f4f5fa'; x.fillRect(0, 0, 1200, 700);
        x.fillStyle = '#5b55f6'; x.fillRect(0, 0, 1200, 64);
        x.fillStyle = '#fff'; x.font = 'bold 28px sans-serif'; x.fillText('Örnek ekran görüntüsü', 24, 42);
        x.fillStyle = '#171a2b'; x.font = '22px sans-serif';
        ['Satış raporu — Kasım', 'Toplam: 1.284.500 ₺', 'Hedef: %92'].forEach((t, i) => x.fillText(t, 40, 140 + i * 48));
        const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
        return blob.arrayBuffer();
      }
      if (cmd === 'send_update') return { version: snap.update.latest, mode: 'sent' };
      if (cmd === 'install_update' || cmd === 'accept_update_offer') return 'downloading';
      if (cmd === 'update_state') return snap.update;
      if (cmd === 'postpone_update') { snap.update.snoozed = true; snap.update.offer = null; return null; }
      if (['screen_clip_cancel', 'screen_watch_stop', 'screen_ink', 'dock_set', 'screen_dismiss', 'phone_stop', 'show_window'].includes(cmd)) return null;
      if (cmd === 'update_settings') {
        if ('seat' in args) snap.settings.seat = args.seat;
        if ('workAvatar' in args) snap.settings.workAvatar = args.workAvatar;
        return structuredClone(snap.settings);
      }
      return snap.settings;
    },
    listen: async (ev, cb) => { (listeners[ev] ||= []).push(cb); },
    invokeRaw: async (cmd, body, headers) => { console.log('[önizleme]', cmd, body.length, 'bayt', headers); return null; },
    onDragDrop: () => {},
    // Önizleme: dosya seçici örnek bir yol döndürür (gönderim animasyonları denenebilsin).
    pick: async (o) => (o?.directory ? ['C:\\Projeler\\Marka Kiti'] : ['C:\\Projeler\\sunum.pdf']),
  };
}

// Önizleme: sahte ekran kareleri.
function previewScreen(session) {
  const c = document.createElement('canvas');
  c.width = 1280; c.height = 720;
  const x = c.getContext('2d');
  $('#sv-info').textContent = '1280 × 720';
  inkEnable(true);
  const tick = async () => {
    if (screenState.watching?.session !== session) return;
    const t = Date.now() / 1000;
    x.fillStyle = '#1e1f2e'; x.fillRect(0, 0, 1280, 720);
    x.fillStyle = '#2b2d42'; x.fillRect(0, 0, 1280, 44);
    x.fillStyle = '#fff'; x.font = '20px sans-serif'; x.fillText('Figma — Ana sayfa tasarımı', 20, 29);
    for (let i = 0; i < 6; i++) { x.fillStyle = `hsl(${(i * 50 + t * 20) % 360} 60% 55%)`; x.fillRect(80 + i * 190, 160 + Math.sin(t + i) * 30, 160, 260); }
    x.fillStyle = '#fff'; x.beginPath(); x.arc(640 + Math.cos(t) * 300, 560, 10, 0, 7); x.fill();
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7));
    showFrame(await blob.arrayBuffer());
    setTimeout(tick, 150);
  };
  setTimeout(tick, 400);
}
