// ==UserScript==
// @name         iPad Scroll Sync
// @description  Menyinkronkan scroll dua jendela Safari yang tampil berdampingan di iPad.
// @version      1.0.0
// @author       Fihaa
// @license      MIT
// @namespace    https://github.com/Holymaiden/ipad-scroll-sync
// @updateURL    https://raw.githubusercontent.com/Holymaiden/ipad-scroll-sync/main/ipad-scroll-sync.user.js
// @downloadURL  https://raw.githubusercontent.com/Holymaiden/ipad-scroll-sync/main/ipad-scroll-sync.user.js
// @match        *://*/*
// @run-at       document-end
// @inject-into  content
// @noframes
// @grant        GM.getValue
// @grant        GM.setValue
// ==/UserScript==

(() => {
  "use strict";
  if (window.top !== window.self) return;

  // Nama kunci penyimpanan. Userscripts menambahkan awalan "<nama file>---".
  const KEY = { state: "iss.state", scroll: "iss.scroll", beat: "iss.beat", place: "iss.place" };

  const PEER_TTL = 8000; // jendela lain dianggap hilang setelah ini (ms)
  const WRITE_GAP = 40; // jeda minimum antar penulisan ke penyimpanan (ms)
  const ID = Math.random().toString(36).slice(2, 10);

  // Status bersama semua jendela. `a` = waktu perubahan terakhir, sekaligus
  // penanda titik nol untuk mode "jarak".
  let S = { on: false, mode: "percent", a: 0 };

  const now = () => Date.now();
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------------------------------------------------------- scroller

  let main = null; // elemen yang di-scroll di jendela ini
  let mainCheckedAt = 0;

  const root = () => document.scrollingElement || document.documentElement;
  const maxTop = (el) => Math.max(0, el.scrollHeight - el.clientHeight);
  const topOf = (el) => clamp(el.scrollTop, 0, maxTop(el)); // buang efek karet iOS

  function isScrollable(el) {
    if (maxTop(el) < 50) return false;
    return el === root() || /auto|scroll|overlay/.test(getComputedStyle(el).overflowY);
  }

  function isLarge(el) {
    if (el === root()) return true;
    const r = el.getBoundingClientRect();
    return r.width * r.height >= innerWidth * innerHeight * 0.4;
  }

  // Banyak aplikasi web men-scroll sebuah <div>, bukan halamannya.
  function findScroller() {
    if (isScrollable(root())) return root();
    let best = null;
    let bestArea = 0;
    for (const fx of [0.5, 0.25, 0.75]) {
      for (const fy of [0.5, 0.25, 0.75]) {
        let el = document.elementFromPoint(innerWidth * fx, innerHeight * fy);
        while (el) {
          if (el !== best && el !== root() && isScrollable(el)) {
            const area = el.clientWidth * el.clientHeight;
            if (area > bestArea) [best, bestArea] = [el, area];
          }
          el = el.parentElement || el.getRootNode().host || null;
        }
      }
    }
    return best || root();
  }

  function scroller() {
    const stale = !main || !main.isConnected || maxTop(main) < 50;
    if (stale && (!main || !main.isConnected || now() - mainCheckedAt > 1000)) {
      mainCheckedAt = now();
      const next = findScroller();
      if (next !== main) {
        main = next;
        anchor = null;
      }
    }
    return main;
  }

  // ------------------------------------------------------------ siapa memimpin
  //
  // Hanya jendela yang digerakkan pengguna yang mengirim posisi. Setiap kali
  // sebuah jendela mengambil alih, ia memakai `epoch` baru (jam perangkat yang
  // sama untuk semua jendela), dan pesan dengan epoch lebih lama diabaikan.
  // Inilah yang mencegah kiri dan kanan saling memicu tanpa henti.

  let leading = false;
  let epoch = 0;
  let seq = 0;
  let seenSeq = 0;
  let touching = false;
  let intent = false; // ada sentuhan/roda/keyboard yang belum disusul pesan lain
  let lastRemote = 0;
  let held = null; // posisi yang datang saat jari masih menempel
  let expected = null; // posisi yang kita pasang sendiri, bukan oleh pengguna
  let heightAtApply = -1;

  let anchor = null; // titik nol mode "jarak" di jendela ini
  let lastDelta = 0;

  function lead() {
    leading = true;
    epoch = Math.max(now(), epoch + 1);
    seq = 0;
    held = null;
    expected = null;
    cancelGlide();
  }

  function currentDelta() {
    const top = topOf(scroller());
    if (anchor === null) anchor = top - lastDelta;
    return top - anchor;
  }

  function onScroll(event) {
    if (!S.on || document.hidden) return;
    const el = event.target === document ? root() : event.target;
    if (!(el instanceof Element)) return;

    if (el !== scroller()) {
      // Pengguna men-scroll area besar lain: jadikan itu yang disinkronkan.
      if (!intent || !isScrollable(el) || !isLarge(el)) return;
      main = el;
      anchor = null;
      expected = null;
    }

    if (expected !== null && Math.abs(el.scrollTop - expected) <= 1.5) return;

    if (!leading) {
      // Ketuk bilah status untuk ke atas tidak menghasilkan event sentuh, jadi
      // pergerakan tanpa sebab lain juga dihitung sebagai milik pengguna.
      const unexplained =
        now() - lastRemote > 500 && el.scrollHeight === heightAtApply && gliding === 0;
      if (!intent && !unexplained) return;
      lead();
    }
    queueSend();
  }

  let sendQueued = false;
  function queueSend() {
    if (sendQueued) return;
    sendQueued = true;
    requestAnimationFrame(() => {
      sendQueued = false;
      if (!leading || !S.on) return;
      const el = scroller();
      const max = maxTop(el);
      lastDelta = currentDelta();
      const msg = {
        from: ID,
        e: epoch,
        n: ++seq,
        t: now(),
        a: S.a,
        r: max ? topOf(el) / max : 0,
        d: lastDelta,
      };
      cast("scroll", msg);
      if (needsStorage()) store("scroll", msg);
    });
  }

  // ----------------------------------------------------------- mengikuti posisi

  let gliding = 0;
  let glidePos = 0;
  let glideTarget = 0;

  function cancelGlide() {
    if (gliding) cancelAnimationFrame(gliding);
    gliding = 0;
  }

  function place(el, top) {
    el.scrollTo({ top, behavior: "instant" });
    expected = el.scrollTop;
    heightAtApply = el.scrollHeight;
  }

  // Pesan antar-situs datang lebih jarang dari 60x per detik, jadi geraknya
  // dihaluskan supaya tidak tampak melompat.
  function glide() {
    const el = scroller();
    const gap = glideTarget - glidePos;
    glidePos = Math.abs(gap) < 1 ? glideTarget : glidePos + gap * 0.35;
    place(el, glidePos);
    gliding = glidePos === glideTarget ? 0 : requestAnimationFrame(glide);
  }

  function follow(msg, viaChannel) {
    if (!S.on || document.hidden || msg.a !== S.a) return;
    if (msg.e < epoch) {
      // Jendela lain belum tahu kita yang memimpin (pesan kita bisa tertimpa
      // di penyimpanan), jadi kirim ulang posisi sampai ia mengalah.
      if (leading) queueSend();
      return;
    }
    if (msg.e === epoch && (leading || msg.n <= seenSeq)) return;

    leading = false;
    epoch = msg.e;
    seenSeq = msg.n;
    lastRemote = now();
    // Jari di jendela ini tidak dilawan. Karena `leading` sudah dilepas, gerakan
    // jari berikutnya mengambil alih lagi dengan epoch yang lebih baru; bila
    // tidak bergerak lagi, posisi yang ditahan dipasang saat jari diangkat.
    held = touching ? { msg, viaChannel } : null;
    if (!touching) moveTo(msg, viaChannel);
  }

  function release() {
    if (held && !leading && S.on && held.msg.a === S.a) moveTo(held.msg, held.viaChannel);
    held = null;
  }

  function moveTo(msg, viaChannel) {
    intent = false;

    const el = scroller();
    if (anchor === null) anchor = topOf(el) - msg.d;
    lastDelta = msg.d;
    const target = clamp(
      S.mode === "percent" ? msg.r * maxTop(el) : anchor + msg.d,
      0,
      maxTop(el),
    );

    if (viaChannel) {
      cancelGlide();
      place(el, target);
    } else {
      glideTarget = target;
      if (!gliding) {
        glidePos = topOf(el);
        gliding = requestAnimationFrame(glide);
      }
    }
  }

  // ------------------------------------------------------- komunikasi antarjendela
  //
  // Situs sama  : BroadcastChannel, langsung.
  // Situs beda  : penyimpanan Userscripts. Perubahannya didengar lewat
  //               browser.storage.onChanged bila ada, dengan polling sebagai
  //               cadangan karena Userscripts tidak menjanjikan akses itu.

  let channel = null;
  let pushWorks = false;
  let wokeAt = Infinity;
  const peers = new Map(); // id -> { t, direct }

  function receive(kind, msg, viaChannel) {
    if (!msg || typeof msg !== "object" || msg.from === ID) return;
    if (kind === "state") return adoptState(msg);
    if (kind === "place") return ui.move(msg);
    if (typeof msg.from !== "string" || !Number.isFinite(msg.d)) return;

    if (!(msg.t >= wokeAt)) return; // kabar dari sebelum halaman ini tampil

    if (kind === "beat") {
      if (!S.on) return;
      const isNew = !peers.has(msg.from);
      markPeer(msg.from, msg.t, viaChannel);
      if (msg.a === S.a && anchor === null && S.on) {
        lastDelta = msg.d;
        anchor = topOf(scroller()) - msg.d;
      }
      if (isNew) beat();
    } else if (kind === "scroll") {
      if (![msg.e, msg.n, msg.r].every(Number.isFinite)) return;
      markPeer(msg.from, msg.t, viaChannel);
      follow(msg, viaChannel);
    }
  }

  function markPeer(id, t, direct) {
    const p = peers.get(id) || { t: 0, direct: false };
    p.t = Math.max(p.t, t);
    p.direct = p.direct || direct;
    peers.set(id, p);
    ui.render();
  }

  function prunePeers() {
    for (const [id, p] of peers) if (now() - p.t > PEER_TTL) peers.delete(id);
  }

  // Penyimpanan tidak perlu disentuh bila semua jendela lain satu situs.
  function needsStorage() {
    prunePeers();
    return peers.size === 0 || [...peers.values()].some((p) => !p.direct);
  }

  function cast(kind, msg) {
    try {
      if (channel) channel.postMessage({ kind, msg });
    } catch {
      /* kanal sudah tertutup */
    }
  }

  // Satu penulisan pada satu waktu; nilai yang menunggu selalu yang terbaru,
  // sehingga posisi akhir tidak pernah hilang.
  const pending = {};
  const writing = {};
  async function store(kind, msg) {
    pending[kind] = msg;
    if (writing[kind]) return;
    writing[kind] = true;
    try {
      while (pending[kind]) {
        const next = pending[kind];
        pending[kind] = null;
        await GM.setValue(KEY[kind], next);
        await sleep(WRITE_GAP);
      }
    } catch (error) {
      console.error("[Scroll Sync] gagal menulis:", error);
    } finally {
      writing[kind] = false;
    }
  }

  function openChannel() {
    if (channel || typeof BroadcastChannel === "undefined") return;
    channel = new BroadcastChannel("ipad-scroll-sync");
    channel.onmessage = ({ data }) => data && receive(data.kind, data.msg, true);
  }

  function closeChannel() {
    if (channel) channel.close();
    channel = null;
  }

  function listenStorage() {
    const api = typeof browser !== "undefined" ? browser : undefined;
    if (!api?.storage?.onChanged) return;
    api.storage.onChanged.addListener((changes) => {
      for (const [name, { newValue }] of Object.entries(changes)) {
        for (const kind of Object.keys(KEY)) {
          if (!name.endsWith(`---${KEY[kind]}`) || !newValue) continue;
          if (newValue.from !== ID) pushWorks = true;
          receive(kind, newValue, false);
        }
      }
    });
  }

  async function pull(...kinds) {
    try {
      const values = await Promise.all(kinds.map((k) => GM.getValue(KEY[k])));
      kinds.forEach((k, i) => receive(k, values[i], false));
    } catch (error) {
      console.error("[Scroll Sync] gagal membaca:", error);
    }
  }

  let polling = false;
  let pollNow = () => {}; // bangunkan loop lebih awal saat status berubah
  const nap = (ms) =>
    new Promise((resolve) => {
      pollNow = resolve;
      setTimeout(resolve, ms);
    });

  async function poll() {
    if (polling) return;
    polling = true;
    while (!document.hidden) {
      if (S.on) {
        await pull("state", "beat", "scroll");
        const relyOnPolling = !pushWorks && needsStorage();
        await nap(!relyOnPolling ? 800 : peers.size ? 80 : 200);
      } else {
        await pull("state");
        if (!S.on) await nap(1500);
      }
    }
    polling = false;
  }

  function beat() {
    if (!S.on || document.hidden) return;
    const msg = { from: ID, t: now(), a: S.a, d: lastDelta };
    cast("beat", msg);
    store("beat", msg);
  }

  async function beatLoop() {
    for (;;) {
      // Jeda acak supaya dua jendela tidak terus menulis bersamaan.
      await sleep(2000 + Math.random() * 1000);
      prunePeers();
      beat();
      ui.render();
    }
  }

  // ------------------------------------------------------------------- status

  function applyState(next) {
    const wasOn = S.on;
    S = next;
    leading = false;
    intent = false;
    expected = null;
    lastDelta = 0;
    cancelGlide();
    anchor = S.on ? topOf(scroller()) : null;
    if (!S.on) peers.clear();
    if (S.on && !wasOn) beat();
    pollNow();
    ui.render();
  }

  function adoptState(msg) {
    if (!Number.isFinite(msg.a) || msg.a <= S.a) return;
    if (msg.mode !== "percent" && msg.mode !== "offset") return;
    applyState({ on: !!msg.on, mode: msg.mode, a: msg.a });
  }

  function changeState(patch) {
    applyState({ ...S, ...patch, a: Math.max(now(), S.a + 1) });
    const msg = { ...S, from: ID };
    cast("state", msg);
    store("state", msg);
  }

  // ------------------------------------------------------------------ tampilan
  //
  // Gaya dipasang lewat el.style (bukan <style>) dan tanpa innerHTML, supaya
  // tetap jalan di situs dengan aturan keamanan (CSP) yang ketat.

  const ui = (() => {
    const make = (tag, style, text) => {
      const el = document.createElement(tag);
      Object.assign(el.style, style);
      if (text) el.textContent = text;
      return el;
    };
    const button = {
      appearance: "none",
      webkitAppearance: "none",
      margin: "0",
      border: "0",
      background: "none",
      color: "inherit",
      font: "inherit",
      boxSizing: "border-box",
      minWidth: "44px",
      height: "44px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "8px",
      padding: "0 12px",
      cursor: "pointer",
      whiteSpace: "nowrap",
      borderRadius: "22px",
      touchAction: "none",
    };

    const host = make("div", {
      all: "initial",
      position: "fixed",
      zIndex: "2147483647",
      right: "16px",
      bottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
      touchAction: "none",
    });
    const bar = make("div", {
      display: "flex",
      alignItems: "center",
      borderRadius: "22px",
      background: "#1b1f27",
      color: "#fff",
      boxShadow: "0 0 0 1px rgba(255,255,255,.22), 0 4px 14px rgba(0,0,0,.35)",
      font: "600 14px/1 -apple-system, system-ui, sans-serif",
      userSelect: "none",
      webkitUserSelect: "none",
    });
    const toggle = make("button", button);
    const dot = make("span", { width: "9px", height: "9px", borderRadius: "50%" });
    const label = make("span", {});
    const mode = make("button", { ...button, borderLeft: "1px solid rgba(255,255,255,.2)" });
    mode.style.borderRadius = "0 22px 22px 0";
    toggle.append(dot, label);
    bar.append(toggle, mode);
    host.attachShadow({ mode: "open" }).append(bar);

    function render() {
      if (!host.isConnected) document.documentElement.append(host);
      const linked = peers.size > 0;
      dot.style.display = S.on ? "block" : "none";
      dot.style.background = linked ? "#3ddc84" : "#ffb84d";
      label.textContent = !S.on ? "⇅" : linked ? "Sinkron aktif" : "Menunggu jendela lain";
      label.style.fontSize = S.on ? "14px" : "20px";
      bar.style.opacity = S.on ? "1" : "0.6";
      toggle.setAttribute("aria-label", S.on ? "Matikan sinkron scroll" : "Nyalakan sinkron scroll");
      toggle.setAttribute("aria-pressed", String(S.on));
      mode.style.display = S.on ? "flex" : "none";
      mode.textContent = S.mode === "percent" ? "Persen" : "Jarak";
      mode.setAttribute(
        "aria-label",
        S.mode === "percent" ? "Mode persen, ganti ke jarak tetap" : "Mode jarak tetap, ganti ke persen",
      );
      fit();
    }

    // Posisi disimpan sebagai pecahan layar supaya cocok di lebar jendela apa
    // pun, lalu dibatasi agar panel tidak pernah keluar layar.
    let spot = null;
    function fit() {
      if (!spot) return;
      const r = bar.getBoundingClientRect();
      host.style.right = `${clamp(spot.x * innerWidth, 4, Math.max(4, innerWidth - r.width - 4))}px`;
      host.style.bottom = `${clamp(spot.y * innerHeight, 4, Math.max(4, innerHeight - r.height - 4))}px`;
    }
    function move(p) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      spot = { x: p.x, y: p.y };
      fit();
    }
    window.addEventListener("resize", fit);

    let drag = null;
    let moved = false;
    bar.addEventListener("pointerdown", (e) => {
      const r = host.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, right: innerWidth - r.right, bottom: innerHeight - r.bottom };
      moved = false;
    });
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      moved = true;
      drag.at = { x: (drag.right - dx) / innerWidth, y: (drag.bottom - dy) / innerHeight };
      move(drag.at);
    });
    const drop = () => {
      if (drag?.at) store("place", { ...drag.at, from: ID });
      drag = null;
    };
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);

    const onTap = (el, action) =>
      el.addEventListener("click", () => {
        if (!moved) action();
        moved = false;
      });
    onTap(toggle, () => changeState({ on: !S.on }));
    onTap(mode, () => changeState({ mode: S.mode === "percent" ? "offset" : "percent" }));

    window.addEventListener("beforeprint", () => (host.style.display = "none"));
    window.addEventListener("afterprint", () => (host.style.display = ""));

    return { host, render, move };
  })();

  // -------------------------------------------------------------------- mulai

  const quiet = { capture: true, passive: true };
  const onOwnUi = (e) => e.composedPath().includes(ui.host);

  window.addEventListener("touchstart", (e) => {
    if (onOwnUi(e)) return;
    touching = true;
    intent = true;
    cancelGlide();
  }, quiet);
  for (const type of ["touchend", "touchcancel"]) {
    window.addEventListener(type, (e) => {
      touching = e.touches.length > 0;
      if (!touching) release();
    }, quiet);
  }
  for (const type of ["wheel", "keydown", "mousedown"]) {
    window.addEventListener(type, (e) => {
      if (!onOwnUi(e)) intent = true;
    }, quiet);
  }
  document.addEventListener("scroll", onScroll, quiet);

  function wake() {
    if (document.hidden) return;
    wokeAt = now();
    openChannel();
    poll();
    beat();
  }
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", (e) => e.persisted && wake());
  window.addEventListener("pagehide", closeChannel);

  (async () => {
    listenStorage();
    ui.render();
    await pull("place", "state");
    anchor = null; // halaman baru: ikut titik nol jendela lain, jangan melompat
    wake();
    beatLoop();
  })();
})();
