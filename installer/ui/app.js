// Nearby kurulum arayüzü. Rust tarafı: info / install / launch komutları (src/main.rs).
const { invoke } = window.__TAURI__.core;
const win = window.__TAURI__.window.getCurrentWindow();
const dialog = window.__TAURI__.dialog;

const T = {
  tr: {
    tagline: "Yerel ağda hızlı ve şifreli dosya paylaşımı",
    f1: "İnternete çıkmadan, aynı ağdaki cihazlara gönderim",
    f2: "Şifreli aktarım, dosya bütünlüğü doğrulaması",
    f3: "Sağ tık menüsünden tek adımda gönderme",
    desktop: "Masaüstüne kısayol ekle",
    location: "Kurulum konumu",
    change: "Değiştir",
    license: "Nearby açık kaynaklıdır ve GPL-3.0 lisansıyla dağıtılır.",
    wait: "Bu işlem birkaç saniye sürer",
    doneLead: "Nearby kullanıma hazır. Aynı ağdaki cihazlar otomatik olarak görünecek.",
    close: "Kapat",
    launch: "Nearby'ı başlat",
    retry: "Tekrar dene",
    errTitle: "Kurulum tamamlanamadı",
    install: { chip: "Yeni kurulum", title: "Nearby'ı kuralım", lead: "Birkaç saniyede kurulur; yönetici izni gerekmez.", go: "Kur", p: "Nearby kuruluyor", d: "Kurulum tamamlandı" },
    update: { chip: "Güncelleme", title: "Nearby'ı güncelleyelim", lead: "Ayarların ve aktarım geçmişin korunur. Nearby açıksa kapatılıp yenilenir.", go: "Güncelle", p: "Nearby güncelleniyor", d: "Güncelleme tamamlandı" },
    repair: { chip: "Zaten kurulu", title: "Nearby bu sürümde kurulu", lead: "Dosyaları yeniden kurarak onarabilirsin. Ayarların korunur.", go: "Onar", p: "Nearby onarılıyor", d: "Onarım tamamlandı" },
    newer: { chip: "Daha yeni sürüm kurulu", title: "Daha yeni bir Nearby kurulu", lead: "Bilgisayarındaki sürüm bu kurulumdan yeni. Bir şey yapmana gerek yok.", go: "Kur" },
    phases: ["Dosyalar hazırlanıyor…", "Nearby kopyalanıyor…", "Kısayollar oluşturuluyor…", "Son dokunuşlar…"],
    installed: (v) => `Kurulu: ${v}`,
    version: (v) => `Sürüm ${v}`,
    pick: "Nearby'ın kurulacağı klasörü seç",
    errors: {
      newer: "Bilgisayarda daha yeni bir Nearby sürümü kurulu.",
      dir: "Geçerli bir kurulum konumu seç.",
      generic: (c) => `Kurulum beklenmedik şekilde durdu (${c}). Nearby'ı kapatıp yeniden dene.`,
    },
  },
  en: {
    tagline: "Fast, encrypted file sharing on your local network",
    f1: "Send to devices on the same network, no internet needed",
    f2: "Encrypted transfers with integrity checks",
    f3: "One-step sending from the right-click menu",
    desktop: "Add a desktop shortcut",
    location: "Install location",
    change: "Change",
    license: "Nearby is open source and distributed under the GPL-3.0 license.",
    wait: "This only takes a few seconds",
    doneLead: "Nearby is ready. Devices on the same network will show up automatically.",
    close: "Close",
    launch: "Launch Nearby",
    retry: "Try again",
    errTitle: "Setup couldn't finish",
    install: { chip: "New install", title: "Let's install Nearby", lead: "Installs in seconds; no administrator rights needed.", go: "Install", p: "Installing Nearby", d: "Installation complete" },
    update: { chip: "Update", title: "Let's update Nearby", lead: "Your settings and transfer history are kept. If Nearby is open it will be restarted.", go: "Update", p: "Updating Nearby", d: "Update complete" },
    repair: { chip: "Already installed", title: "This version is already installed", lead: "You can reinstall the files to repair it. Your settings are kept.", go: "Repair", p: "Repairing Nearby", d: "Repair complete" },
    newer: { chip: "Newer version installed", title: "A newer Nearby is installed", lead: "The version on this computer is newer than this installer. Nothing to do.", go: "Install" },
    phases: ["Preparing files…", "Copying Nearby…", "Creating shortcuts…", "Finishing up…"],
    installed: (v) => `Installed: ${v}`,
    version: (v) => `Version ${v}`,
    pick: "Choose where to install Nearby",
    errors: {
      newer: "A newer version of Nearby is installed on this computer.",
      dir: "Choose a valid install location.",
      generic: (c) => `Setup stopped unexpectedly (${c}). Close Nearby and try again.`,
    },
  },
};

const $ = (id) => document.getElementById(id);
let lang = (navigator.language || "tr").toLowerCase().startsWith("tr") ? "tr" : "en";
let info = null;
let exe = null;
let busy = false;
let lastError = null;

function show(step) {
  for (const s of document.querySelectorAll(".step")) s.hidden = s.id !== `s-${step}`;
}

function render() {
  const t = T[lang];
  document.documentElement.lang = lang;
  $("lang").textContent = lang === "tr" ? "EN" : "TR";
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t[el.dataset.i18n];
  if (!info) return;
  const m = t[info.mode];
  $("chip").textContent = info.installed && (info.mode === "update" || info.mode === "newer") ? `${m.chip} · ${t.installed(info.installed)}` : m.chip;
  $("chip").classList.toggle("warn", info.mode === "newer");
  $("title").textContent = m.title;
  $("lead").textContent = m.lead;
  $("go").textContent = m.go;
  $("go").disabled = info.mode === "newer";
  $("dir").textContent = $("dir").title = info.dir;
  $("change").disabled = info.dir_locked;
  $("ver").textContent = `Nearby ${t.version(info.version)}`;
  if (m.p) $("ptitle").textContent = m.p;
  if (m.d) $("dtitle").textContent = m.d;
  if (lastError) $("errmsg").textContent = errorText(lastError);
}

function errorText(e) {
  const t = T[lang].errors;
  if (e === "newer" || e === "dir") return t[e];
  return t.generic(String(e).replace(/^code:/, ""));
}

// İlerleme: kurulum birkaç saniye sürer ve ara durum bildirmez. Çubuk zamanla %92'ye
// yavaşlayarak yaklaşır; kurulum bitince %100'e tamamlanır. Çok hızlı bitse bile
// en az ~2 sn gösterilir ki kullanıcı ne olduğunu görsün.
function animateProgress() {
  const t0 = performance.now();
  let pct = 0;
  let phase = -1;
  const tick = () => {
    const s = (performance.now() - t0) / 1000;
    pct = Math.max(pct, 92 * (1 - Math.exp(-s / 2.2)));
    set(pct);
    const p = Math.min(3, Math.floor(pct / 24));
    if (p !== phase) { phase = p; $("pstatus").textContent = T[lang].phases[p]; }
  };
  const set = (v) => { $("fill").style.width = `${v}%`; $("pct").textContent = `${Math.round(v)}%`; };
  tick();
  const timer = setInterval(tick, 120);
  return {
    minDone: new Promise((r) => setTimeout(r, 2000)),
    finish() { clearInterval(timer); $("pstatus").textContent = T[lang].phases[3]; set(100); },
    stop() { clearInterval(timer); },
  };
}

async function run() {
  if (busy || !info || info.mode === "newer") return;
  busy = true;
  lastError = null;
  show("progress");
  render();
  const bar = animateProgress();
  try {
    const result = invoke("install", { opts: { dir: info.dir, desktopShortcut: $("desktop").checked } });
    const [path] = await Promise.all([result, bar.minDone]);
    exe = path;
    bar.finish();
    await new Promise((r) => setTimeout(r, 450));
    show("done");
    $("launch").focus();
  } catch (e) {
    bar.stop();
    lastError = e;
    render();
    show("error");
  } finally {
    busy = false;
  }
}

$("go").onclick = run;
$("retry").onclick = async () => { info = await invoke("info"); render(); run(); };
$("launch").onclick = () => invoke("launch", { exe }).catch(() => win.close());
$("finish").onclick = $("errclose").onclick = () => win.close();
$("min").onclick = () => win.minimize();
$("close").onclick = () => { if (!busy) win.close(); };
$("lang").onclick = () => { lang = lang === "tr" ? "en" : "tr"; render(); };
$("change").onclick = async () => {
  const picked = await dialog.open({ directory: true, title: T[lang].pick, defaultPath: info.dir });
  if (typeof picked === "string" && picked) {
    // Seçilen klasörün içine "Nearby" alt klasörü açılır (seçilen zaten Nearby değilse).
    info.dir = /[\\/]nearby$/i.test(picked) ? picked : `${picked.replace(/[\\/]+$/, "")}\\Nearby`;
    render();
  }
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !busy) win.close();
});
document.addEventListener("contextmenu", (e) => e.preventDefault());

(async () => {
  info = await invoke("info");
  render();
  show("ready");
  await win.show();
})();
