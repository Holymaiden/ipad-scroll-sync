// ==UserScript==
// @name         iPad Scroll Sync
// @description  Keeps two side-by-side Safari windows on iPad in step: scrolling and Next/Previous buttons.
// @version      1.1.0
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

  // Storage keys. Userscripts prefixes them with "<file name>---".
  const KEY = {
    state: "iss.state",
    scroll: "iss.scroll",
    beat: "iss.beat",
    click: "iss.click",
    place: "iss.place",
  };

  const PEER_TTL = 8000; // other windows count as gone after this (ms)
  const WRITE_GAP = 40; // minimum gap between storage writes (ms)
  const ID = Math.random().toString(36).slice(2, 10);

  // State shared by all windows. `a` is the time of the last change and also
  // identifies the zero point used by distance mode.
  let S = { on: false, mode: "percent", click: "off", a: 0 };

  const now = () => Date.now();
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Scroller

  let main = null; // the element being scrolled in this window
  let mainCheckedAt = 0;

  const root = () => document.scrollingElement || document.documentElement;
  const maxTop = (el) => Math.max(0, el.scrollHeight - el.clientHeight);
  const topOf = (el) => clamp(el.scrollTop, 0, maxTop(el)); // drops iOS rubber-banding

  function isScrollable(el) {
    if (maxTop(el) < 50) return false;
    return el === root() || /auto|scroll|overlay/.test(getComputedStyle(el).overflowY);
  }

  function isLarge(el) {
    if (el === root()) return true;
    const r = el.getBoundingClientRect();
    return r.width * r.height >= innerWidth * innerHeight * 0.4;
  }

  // Many web apps scroll a <div> instead of the page.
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

  // Leadership
  //
  // Only the window moved by the user sends its position. Taking over starts a
  // new `epoch` (all windows share the device clock) and messages from older
  // epochs are ignored, so the two sides never keep triggering each other.

  let leading = false;
  let epoch = 0;
  let seq = 0;
  let seenSeq = 0;
  let touching = false;
  let intent = false; // touch, wheel or key input not yet followed by a remote message
  let lastRemote = 0;
  let held = null; // position received while a finger is down
  let expected = null; // position set by us rather than by the user
  let heightAtApply = -1;

  let anchor = null; // zero point of distance mode in this window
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
      // The user scrolled another large area, so sync that one instead.
      if (!intent || !isScrollable(el) || !isLarge(el)) return;
      main = el;
      anchor = null;
      expected = null;
    }

    if (expected !== null && Math.abs(el.scrollTop - expected) <= 1.5) return;

    if (!leading) {
      // Tapping the status bar scrolls to the top without a touch event, so
      // otherwise unexplained movement counts as the user's too.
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

  // Following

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

  // Cross-site messages arrive at less than 60 per second, so ease between them.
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
      // The other window missed that we lead (our message can be overwritten in
      // storage), so resend until it yields.
      if (leading) queueSend();
      return;
    }
    if (msg.e === epoch && (leading || msg.n <= seenSeq)) return;

    leading = false;
    epoch = msg.e;
    seenSeq = msg.n;
    lastRemote = now();
    // Never fight a finger on this window. `leading` is already released, so the
    // next finger movement takes over with a newer epoch. If it does not move
    // again, the held position is applied when the finger lifts.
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

  // Messaging
  //
  // Same site: BroadcastChannel.
  // Different sites: Userscripts storage, observed through
  // browser.storage.onChanged when available. Userscripts does not document
  // that access, so polling is the fallback.

  let channel = null;
  let pushWorks = false;
  let wokeAt = Infinity;
  const peers = new Map(); // id -> { t, direct }

  function receive(kind, msg, viaChannel) {
    if (!msg || typeof msg !== "object" || msg.from === ID) return;
    if (kind === "state") return adoptState(msg);
    if (kind === "place") return ui.move(msg);
    if (kind === "click") return receiveClick(msg);
    if (typeof msg.from !== "string" || !Number.isFinite(msg.d)) return;

    if (!(msg.t >= wokeAt)) return; // sent before this page was shown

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

  // Storage is not needed when every other window is on the same site.
  function needsStorage() {
    prunePeers();
    return peers.size === 0 || [...peers.values()].some((p) => !p.direct);
  }

  function cast(kind, msg) {
    try {
      if (channel) channel.postMessage({ kind, msg });
    } catch {
      /* channel already closed */
    }
  }

  // One write at a time. Only the newest value waits, so the final position is
  // never lost.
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
      console.error("[Scroll Sync] write failed:", error);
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
      console.error("[Scroll Sync] read failed:", error);
    }
  }

  let polling = false;
  let pollNow = () => {}; // wakes the loop early when the state changes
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
        await pull("state", "beat", "scroll", "click");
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
      // Random delay so two windows do not keep writing at the same moment.
      await sleep(2000 + Math.random() * 1000);
      prunePeers();
      beat();
      ui.render();
    }
  }

  // Click sync
  //
  // Sends what the button means, not where it was tapped: "Next" in one window
  // looks for the next button in the other, even if the site, language or layout
  // differs. Mirrored clicks have isTrusted = false, so they never echo back.

  const CLICK_MODES = ["off", "next", "all"];
  const CLICKABLE =
    'a[href], button, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], ' +
    '[onclick], input[type="button"], input[type="submit"], input[type="image"]';

  const NOUN =
    "(?:page|chapter|chap|ch|episode|ep|post|article|slide|image|photo|section|part|topic|lesson|" +
    "step|unit|module|question|issue|halaman|laman|bab|artikel|gambar|foto|soal|materi|bagian|langkah)";
  const WORD = {
    next: "(?:next|berikut(?:nya)?|selanjutnya|lanjut|siguiente|suivante?|weiter|pr[oó]xim[oa])",
    prev: "(?:prev(?:ious)?|sebelum(?:nya)?|anterior|pr[eé]c[eé]dente?|zurück)",
  };
  const CJK = {
    next: /^(?:次(?:へ|の.{1,4}|ページ)?|下一?(?:页|頁|章|话|話|集|篇|个|個)|다음(?: ?(?:화|페이지|글))?)$/,
    prev: /^(?:前(?:へ|の.{1,4}|ページ)|上一?(?:页|頁|章|话|話|集|篇|个|個)|이전(?: ?(?:화|페이지|글))?)$/,
  };
  const pattern = (dir) => ({
    exact: new RegExp(`^(?:go to |ke )?(?:the )?(?:${NOUN} )?${WORD[dir]}(?: ${NOUN})?$`, "i"),
    lead: new RegExp(`^${WORD[dir]}(?=[ :])`, "i"),
    arrow: dir === "next" ? /^[›→>▶❯⟩]$/ : /^[‹←<◀❮⟨]$/,
    icon: new RegExp(`(?:chevron|arrow|angle|caret) (?:\\w+ )?${dir === "next" ? "right" : "left"}`),
    rel: dir === "next" ? /(?:^|\s)next(?:\s|$)/i : /(?:^|\s)prev(?:ious)?(?:\s|$)/i,
    token: dir === "next" ? /(?:^| )next(?: |$)/ : /(?:^| )prev(?:ious)?(?: |$)/,
  });
  const DIRECTION = { next: pattern("next"), prev: pattern("prev") };
  const SLIDER = /(?:^| )(?:swiper|slick|carousel|slider|slide|splide|flickity|glide|image|photo|gambar|foto)(?: |$)/;

  const clean = (text) => (text || "").replace(/\s+/g, " ").trim().slice(0, 80);

  function namesOf(el) {
    const image = el.querySelector("img[alt]");
    return [
      el.innerText,
      el.localName === "input" ? el.value : "",
      el.getAttribute("aria-label"),
      el.getAttribute("title"),
      image && image.alt,
    ]
      .map(clean)
      .filter(Boolean);
  }
  const nameOf = (el) => (namesOf(el)[0] || "").toLowerCase();

  // Words from class and id, such as "btnNext" or "fa-chevron-right".
  function tokensOf(el) {
    const icon = el.querySelector("svg, i");
    return [el, icon]
      .filter(Boolean)
      .flatMap((e) => [e.getAttribute("class"), e.id, e.getAttribute("data-icon")])
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/[^a-z]+/g, " ");
  }

  // Detects next/previous buttons. A higher score means more certain.
  function direction(el) {
    const names = namesOf(el);
    const tokens = tokensOf(el);
    let best = null;
    for (const dir of ["next", "prev"]) {
      const p = DIRECTION[dir];
      let score = p.rel.test(el.getAttribute("rel") || "") ? 4 : 0;
      for (const name of names) {
        const bare = clean(name.replace(/[‹›«»←→<>▶◀❮❯⟨⟩|.…:]+(?=\s|$)|(?:^|\s)[‹›«»←→<>▶◀❮❯⟨⟩|]+/g, " "));
        if (p.exact.test(bare) || CJK[dir].test(bare)) score = Math.max(score, 4);
        else if (p.arrow.test(name) || p.lead.test(bare)) score = Math.max(score, 2);
      }
      const wordless = !names.some((name) => /[\p{L}\p{N}]/u.test(name));
      if (wordless && (p.token.test(tokens) || p.icon.test(tokens))) score = Math.max(score, 2);
      if (score && (!best || score > best.score)) best = { dir, score };
    }
    if (best) best.slider = SLIDER.test(`${tokens} ${names.join(" ").toLowerCase()}`);
    return best;
  }

  function isVisible(el) {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  }

  // POST forms, downloads and new tabs are never mirrored: they could submit
  // twice or be blocked by Safari.
  function canMirror(el) {
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
    if (el.localName === "a") {
      if (el.hasAttribute("download")) return false;
      if (el.target && el.target !== "_self" && el.target !== "_top") return false;
      if (el.protocol && !/^(?:https?|javascript):$/.test(el.protocol)) return false;
    }
    const submits = el.form && (el.type === "submit" || el.type === "image");
    return !(submits && (el.getAttribute("formmethod") || el.form.method).toLowerCase() === "post");
  }

  function clickedElement(event) {
    const path = event.composedPath().filter((e) => e instanceof Element);
    const known = path.find((e) => e.matches(CLICKABLE));
    if (known) return known;
    // A <div> turned into a button by JavaScript usually has a pointer cursor.
    let found = null;
    for (const e of path) {
      if (e === document.body || getComputedStyle(e).cursor !== "pointer") break;
      found = e;
    }
    return found;
  }

  function pathOf(el) {
    if (el.getRootNode() !== document) return null;
    const steps = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      let nth = 1;
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) {
        if (s.localName === e.localName) nth++;
      }
      steps.unshift(`${CSS.escape(e.localName)}:nth-of-type(${nth})`);
    }
    return `html > ${steps.join(" > ")}`;
  }

  // Page address without the language code, so /en/ch-1 and /id/ch-1 match.
  const pageKey = () =>
    location.host + location.pathname.replace(/\/[a-z]{2}(?:-[a-z]{2})?(?=\/|$)/gi, "");

  const usable = (el) => isVisible(el) && canMirror(el);
  const sameName = (name) =>
    name ? [...document.querySelectorAll(CLICKABLE)].filter((el) => nameOf(el) === name && usable(el)) : [];

  // Time of the last click this tab handled. Kept per tab so a click that arrives
  // during navigation can be caught up.
  const SEEN = "ipad-scroll-sync.click";
  let clickSeen = 0;
  try {
    clickSeen = Number(sessionStorage.getItem(SEEN)) || 0;
  } catch {
    /* session storage is blocked */
  }
  function rememberClick(t) {
    clickSeen = t;
    try {
      sessionStorage.setItem(SEEN, String(t));
    } catch {
      /* session storage is blocked */
    }
  }

  // After a link is pressed the old page stays alive until the new one arrives.
  // It must not send or consume clicks meanwhile; the new page catches up
  // through `missedWhileLoading`.
  let leavingUntil = 0;
  function noteLeaving(el, event) {
    const link = el.closest("a[href]");
    if (!link || !event || event.defaultPrevented || !/^https?:$/.test(link.protocol)) return;
    const bare = (url) => url.split("#")[0];
    if (bare(link.href) !== bare(location.href)) leavingUntil = now() + 10000;
  }

  function press(el) {
    let event = null;
    const grab = (e) => (event = e);
    window.addEventListener("click", grab, true);
    el.click();
    window.removeEventListener("click", grab, true);
    noteLeaving(el, event);
  }

  function onClick(event) {
    if (now() < leavingUntil) return;
    if (!S.on || S.click === "off" || !event.isTrusted || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || onOwnUi(event)) return;
    const el = clickedElement(event);
    if (!el || !canMirror(el)) return;
    const found = direction(el);
    if (!found && S.click !== "all") return;

    const name = nameOf(el);
    const twins = found ? [] : sameName(name);
    const msg = {
      from: ID,
      t: Math.max(now(), clickSeen + 1),
      dir: found ? found.dir : null,
      slider: !!found?.slider,
      name,
      index: twins.indexOf(el),
      count: twins.length,
      path: pathOf(el),
      page: pageKey(),
    };
    rememberClick(msg.t);
    cast("click", msg);
    store("click", msg);
    setTimeout(noteLeaving, 0, el, event);
  }

  function receiveClick(msg) {
    if (!S.on || S.click === "off" || document.hidden || now() < leavingUntil) return;
    if (!Number.isFinite(msg.t) || msg.t <= clickSeen) return;
    if (msg.dir !== "next" && msg.dir !== "prev" && S.click !== "all") return;
    const missedWhileLoading = clickSeen > 0 && now() - clickSeen < 15000 && now() - msg.t < 10000;
    if (!(msg.t >= wokeAt) && !missedWhileLoading) return;
    rememberClick(msg.t);
    mirrorClick(msg);
  }

  function findTarget(msg) {
    let twin = null;
    if (typeof msg.path === "string" && msg.page === pageKey()) {
      try {
        twin = document.querySelector(msg.path);
      } catch {
        /* invalid path */
      }
    }

    if (msg.dir) {
      let best = null;
      let bestScore = 0;
      for (const el of document.querySelectorAll(CLICKABLE)) {
        const found = direction(el);
        if (!found || found.dir !== msg.dir || found.slider !== msg.slider) continue;
        const score = found.score + (nameOf(el) === msg.name ? 1 : 0) + (el === twin ? 2 : 0);
        if (score > bestScore && usable(el)) [best, bestScore] = [el, score];
      }
      return best;
    }

    if (twin && usable(twin)) return twin;
    const same = sameName(msg.name);
    if (same.length === 1) return same[0];
    return same.length === msg.count ? same[msg.index] || null : null;
  }

  // Sites without a recognizable button often declare the next page in <head>.
  function headLink(msg) {
    if (!msg.dir || msg.slider) return null;
    const link = document.querySelector(`link[rel~="${msg.dir}"][href]`);
    return link && new URL(link.href).origin === location.origin ? link.href : null;
  }

  let clickJob = 0;
  async function mirrorClick(msg) {
    const job = ++clickJob;
    // Buttons can appear late on pages rendered by JavaScript.
    for (let i = 0; i < 12; i++) {
      const target = findTarget(msg);
      if (target) return press(target);
      const address = i > 1 && headLink(msg);
      if (address) {
        leavingUntil = now() + 10000;
        return location.assign(address);
      }
      await sleep(250);
      if (job !== clickJob || !S.on) return;
    }
    ui.notice("Tombol tidak ditemukan");
  }

  // State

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
    const click = CLICK_MODES.includes(msg.click) ? msg.click : "off";
    applyState({ on: !!msg.on, mode: msg.mode, click, a: msg.a });
  }

  function changeState(patch) {
    applyState({ ...S, ...patch, a: Math.max(now(), S.a + 1) });
    const msg = { ...S, from: ID };
    cast("state", msg);
    store("state", msg);
  }

  // Interface
  //
  // Styled through el.style (no <style>) and built without innerHTML so it works
  // on sites with a strict Content Security Policy.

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
      minWidth: "44px",
      maxWidth: "calc(100vw - 24px)",
      userSelect: "none",
      webkitUserSelect: "none",
    });
    const toggle = make("button", button);
    const dot = make("span", { width: "9px", height: "9px", borderRadius: "50%" });
    const label = make("span", {});
    const mode = make("button", { ...button, borderLeft: "1px solid rgba(255,255,255,.2)" });
    const click = make("button", { ...button, borderLeft: "1px solid rgba(255,255,255,.2)" });
    mode.style.borderRadius = "0";
    click.style.borderRadius = "0 22px 22px 0";
    Object.assign(label.style, { overflow: "hidden", textOverflow: "ellipsis" });
    toggle.style.minWidth = "0";
    toggle.style.flex = "1 1 auto";
    mode.style.flexShrink = click.style.flexShrink = dot.style.flexShrink = "0";
    toggle.append(dot, label);
    bar.append(toggle, mode, click);
    host.attachShadow({ mode: "open" }).append(bar);

    function render() {
      if (!host.isConnected) document.documentElement.append(host);
      const linked = peers.size > 0;
      dot.style.display = S.on ? "block" : "none";
      dot.style.background = linked ? "#3ddc84" : "#ffb84d";
      label.textContent = !S.on
        ? "⇅"
        : note || (linked ? "Sinkron aktif" : "Menunggu jendela lain");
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
      click.style.display = S.on ? "flex" : "none";
      click.textContent = { off: "Klik: mati", next: "Klik: next", all: "Klik: semua" }[S.click];
      click.setAttribute(
        "aria-label",
        {
          off: "Sinkron klik mati, ganti ke tombol next dan previous saja",
          next: "Sinkron klik untuk next dan previous, ganti ke semua tombol",
          all: "Sinkron klik untuk semua tombol, matikan",
        }[S.click],
      );
      fit();
    }

    let note = "";
    let noteTimer = 0;
    function notice(text) {
      note = text;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        note = "";
        render();
      }, 3000);
      render();
    }

    // Stored as a fraction of the screen to fit any window width, then clamped so
    // the panel never leaves the screen.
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
    onTap(click, () =>
      changeState({ click: CLICK_MODES[(CLICK_MODES.indexOf(S.click) + 1) % CLICK_MODES.length] }),
    );

    window.addEventListener("beforeprint", () => (host.style.display = "none"));
    window.addEventListener("afterprint", () => (host.style.display = ""));

    return { host, render, move, notice };
  })();

  // Start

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
  window.addEventListener("click", onClick, quiet);

  function wake() {
    if (document.hidden) return;
    wokeAt = now();
    openChannel();
    poll();
    beat();
  }
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    leavingUntil = 0;
    wake();
  });
  window.addEventListener("pagehide", closeChannel);

  (async () => {
    listenStorage();
    ui.render();
    await pull("place", "state");
    anchor = null; // new page: adopt the other window's zero point instead of jumping
    wake();
    beatLoop();
  })();
})();
