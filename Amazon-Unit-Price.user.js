// ==UserScript==
// @name        Amazon Unit Price
// @namespace   https://github.com/VitaKaninen
// @version     0.15.0
// @author      VitaKaninen
// @description Pick "Show pricing window" from the userscript menu on Amazon: a popup table of search results with price per ounce; start/pause collecting, filter, sort, remove.
// @match       https://www.amazon.com/*
// @run-at      document-start
// @noframes
// @inject-into content
// @grant       GM_setValue
// @grant       GM_getValue
// @grant       GM_deleteValue
// @grant       GM_listValues
// @grant       GM_addValueChangeListener
// @grant       GM_registerMenuCommand
// @grant       GM_addStyle
// @grant       GM_info
// @updateURL   https://raw.githubusercontent.com/VitaKaninen/Amazon-Unit-Price/main/Amazon-Unit-Price.user.js
// @downloadURL https://raw.githubusercontent.com/VitaKaninen/Amazon-Unit-Price/main/Amazon-Unit-Price.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ---- units: [regex source, kind, ounces per unit]; order matters (fl oz before oz, mg before g)
  const UNITS = [
    ['fl\\.?\\s*oz|fluid\\s*ounces?', 'vol', 1],
    ['ounces?|oz', 'wt', 1],
    ['pounds?|lbs?', 'wt', 16],
    ['kilograms?|kgs?', 'wt', 35.274],
    ['milligrams?|mg', null, 0],
    ['grams?|gr|g', 'wt', 0.035274],
    ['milliliters?|millilitres?|ml', 'vol', 0.033814],
    ['centiliters?|centilitres?|cl', 'vol', 0.33814],
    ['liters?|litres?|ltrs?|l', 'vol', 33.814],
    ['gallons?|gal', 'vol', 128],
    ['quarts?|qts?', 'vol', 32],
    ['pints?|pts?', 'vol', 16],
  ];
  const GRAM = UNITS.find(u => u[0].startsWith('grams'));
  const OUNCE = UNITS.find(u => u[0].startsWith('ounces'));
  const UNIT_ALT = UNITS.map(u => '(' + u[0] + ')').join('|');
  const SIZE_RE = new RegExp('(\\d+(?:\\.\\d+)?|\\.\\d+)\\s*-?\\s*(?:' + UNIT_ALT + ')(?![a-z])', 'gi');
  const UNIT_ONLY_RE = new RegExp('^\\s*(\\d+(?:\\.\\d+)?)?\\s*(?:' + UNIT_ALT + ')\\s*$', 'i');
  const UNITPRICE_RE = /\(\s*\$\s*([\d,]+(?:\.\d+)?)(?:\s*\$\s*[\d,]+(?:\.\d+)?)?\s*\/\s*([^)]{1,25})\)/;
  const DISAGREE = 0.2;
  const PACK_MISS = 0.05;
  const ASIN_RE = /^[A-Z0-9]{10}$/;

  // Normalises thousands separators and decimal commas in a title.
  function normNums(s) {
    return s.replace(/(\d),(\d{3})(?!\d)/g, '$1$2').replace(/(\d),(\d)/g, '$1.$2');
  }

  // Which UNITS row a regex match hit (groups 2.. of SIZE_RE / UNIT_ONLY_RE).
  function unitOf(m, first) {
    for (let i = 0; i < UNITS.length; i++) if (m[first + i] !== undefined) return UNITS[i];
    return null;
  }

  // Pack count from a title: "6 x 12 oz", "10 (28 Oz.) Jars", "Pack of 6", "6-Pack", "Case of 12", "6 Count".
  function packCount(t, m) {
    const before = t.slice(0, m.index);
    const after = t.slice(m.index + m[0].length);
    let r = before.match(/(\d+)\s*(?:x|×|\*)\s*$/i) || after.match(/^\s*(?:x|×|\*)\s*(\d+)(?![\d.]|\s*(?:fl|oz|ml|g|l\b))/i)
      || before.match(/(?:^|[^\d.])(\d+)\s*\(\s*$/);
    if (r) return +r[1];
    if (/^\s*\(?\s*total/i.test(after)) return 1;
    r = t.match(/\b(?:pack|case|set|box)\s+of\s+(\d+)/i) || t.match(/\b(\d+)\s*-?\s*(?:pack|pk|packs)\b/i)
      || t.match(/\b(\d+)\s*-?\s*(?:count|ct)\b/i);
    return r && +r[1] > 0 ? +r[1] : 1;
  }

  // Total size of a listing from its title: {oz, kind, text} or null. Grams only when no other unit (nutrition facts).
  function parseSize(title) {
    const t = normNums(title || '');
    SIZE_RE.lastIndex = 0;
    let m, gram = null;
    while ((m = SIZE_RE.exec(t))) {
      const u = unitOf(m, 2);
      if (!u || !u[1]) continue;
      if (/^\s*(?:of\s+)?(?:protein|fiber|fibre|sugars?|fat|carbs?|net\b)/i.test(t.slice(m.index + m[0].length))) continue;
      const each = parseFloat(m[1]) * u[2];
      if (!(each > 0)) continue;
      const n = packCount(t, m);
      const res = { oz: each * n, n, kind: u[1], text: (n > 1 ? n + ' × ' : '') + m[0].trim() };
      if (u === GRAM) { if (!gram) gram = res; continue; }
      return res;
    }
    return gram;
  }

  // Amazon's "($0.31/Ounce)" text -> {perOz, kind, raw} (perOz null when the unit is Count etc.).
  function parseUnitPrice(text) {
    const m = (text || '').match(UNITPRICE_RE);
    if (!m) return null;
    const price = parseFloat(m[1].replace(/,/g, ''));
    const unitText = m[2].trim();
    const raw = '$' + m[1] + '/' + unitText;
    const um = unitText.match(UNIT_ONLY_RE);
    const u = um && unitOf(um, 2);
    if (!u || !u[1]) return { perOz: null, kind: null, raw };
    const qty = (um[1] ? parseFloat(um[1]) : 1) * u[2];
    return { perOz: price / qty, kind: u[1], raw, bareOz: u === OUNCE };
  }

  // Parses "$1,234.56" -> 1234.56.
  function parsePrice(s) {
    const m = (s || '').match(/\$\s*([\d,]+(?:\.\d+)?)/);
    return m ? parseFloat(m[1].replace(/,/g, '')) : null;
  }

  // Combines listing fields into the stored record.
  function buildItem(asin, title, priceText, cardText, page) {
    const price = parsePrice(priceText);
    const size = parseSize(title);
    const amz = parseUnitPrice(cardText);
    const calc = price != null && size ? price / size.oz : null;
    let perOz = null, kind = null, src = '', warn = '';
    if (amz && amz.perOz != null) {
      perOz = amz.perOz; kind = amz.kind; src = 'amazon';
      if (amz.bareOz && size && size.kind === 'vol') kind = 'vol'; // Amazon writes "/ounce" for liquids too
      if (calc != null && size.kind === kind && Math.abs(calc - perOz) / perOz > DISAGREE) {
        const single = price / (size.oz / size.n);
        if (size.n > 1 && Math.abs(single - perOz) / perOz < PACK_MISS) {
          warn = "Amazon's $" + perOz.toFixed(3) + '/oz ignores the ' + size.n + '-pack; using the title';
          perOz = calc; src = 'title';
        } else warn = 'From title: $' + calc.toFixed(3) + '/oz';
      }
    } else if (calc != null) {
      perOz = calc; kind = size.kind; src = 'title';
    }
    return {
      asin, title, price, page,
      size: size ? size.text : '', sizeOz: size ? size.oz : null,
      amzUnit: amz ? amz.raw : '', perOz, kind, src, warn,
    };
  }

  // ---- page reading (DOM; exported for tests)
  // Outermost element per ASIN that holds a heading and no other ASIN (inner add-to-cart/compare boxes repeat the ASIN).
  function findCards() {
    const out = [];
    document.querySelectorAll('[data-asin]').forEach(card => {
      const asin = card.getAttribute('data-asin');
      if (!ASIN_RE.test(asin) || !card.querySelector('h2')) return;
      if (card.parentElement && card.parentElement.closest('[data-asin="' + asin + '"]')) return;
      for (const x of card.querySelectorAll('[data-asin]')) {
        const a = x.getAttribute('data-asin');
        if (a !== asin && ASIN_RE.test(a)) return;
      }
      out.push([asin, card]);
    });
    return out;
  }

  // Longest heading text in a card, else the image alt.
  function cardTitle(card) {
    let best = '';
    card.querySelectorAll('h2').forEach(h => {
      const s = (h.getAttribute('aria-label') || h.textContent || '').replace(/\s+/g, ' ').trim();
      if (s.length > best.length) best = s;
    });
    if (!best) { const img = card.querySelector('img[alt]'); if (img) best = img.alt.trim(); }
    return best.replace(/^Sponsored Ad\s*[-–]\s*/i, '');
  }

  // Main price of a card, skipping struck-through and unit prices.
  function cardPrice(card) {
    for (const p of card.querySelectorAll('.a-price')) {
      if (p.closest('.a-text-price') || p.getAttribute('data-a-strike') === 'true') continue;
      const off = p.querySelector('.a-offscreen');
      const s = off ? off.textContent : p.textContent;
      if (parsePrice(s) != null) return s;
    }
    return '';
  }

  // Largest picture of a card (srcset), else its src.
  function cardImage(card) {
    const img = card.querySelector('img.s-image') || card.querySelector('img[srcset], img[src*="/images/I/"]');
    if (!img) return '';
    let best = img.src || '', bx = 0;
    for (const part of (img.getAttribute('srcset') || '').split(',')) {
      const [u, d] = part.trim().split(/\s+/);
      const x = parseFloat(d) || 0;
      if (u && x > bx) { bx = x; best = new URL(u, location.href).href; }
    }
    return best;
  }

  // Records for every result currently on the page.
  function readPage() {
    const page = +(new URLSearchParams(location.search).get('page') || 1);
    const out = [];
    for (const [asin, card] of findCards()) {
      const title = cardTitle(card);
      if (!title) continue;
      const rec = buildItem(asin, title, cardPrice(card), card.textContent.replace(/\s+/g, ' '), page);
      rec.img = cardImage(card);
      out.push(rec);
    }
    return out;
  }

  // Amazon image URL without its size modifier ("71ab._AC_UL320_.jpg" -> "71ab.jpg") = the original.
  function fullImg(u) {
    return (u || '').replace(/(\/images\/I\/[^/.]+)\._[^/]*(\.[a-z]+)$/i, '$1$2');
  }

  // Product page HTML -> [{big, small}] from its colorImages 'initial' list; [] if absent.
  function parseGallery(html) {
    const at = html.search(/['"]colorImages['"]\s*:/);
    if (at < 0) return [];
    const ini = html.slice(at, at + 400000).search(/['"]initial['"]\s*:\s*(?:[\w.$]+\(\s*['"])?\[/); // 'initial': A.$.parseJSON('[...]')
    if (ini < 0) return [];
    let block = html.slice(at + ini, at + 400000);
    const end = block.indexOf('}]');
    if (end > 0) block = block.slice(0, end + 2);
    const larges = [...block.matchAll(/"large"\s*:\s*"([^"]+)"/g)].map(m => m[1]);
    const hires = [...block.matchAll(/"hiRes"\s*:\s*(?:null|"([^"]*)")/g)].map(m => m[1] || '');
    const pair = hires.length === larges.length;
    return larges.map((l, i) => ({ big: (pair && hires[i]) || l, small: l }));
  }

  // Product page HTML -> {parent, ptd, pgid, list: [{asin, label}]} from its twister data; list [] when no options.
  function parseOptions(html) {
    const g = k => (html.match(new RegExp('"' + k + '"\\s*:\\s*"([^"]*)"')) || [])[1] || '';
    const out = { parent: g('parentAsin'), ptd: g('ptd'), pgid: g('pgid'), list: [] };
    const i = html.indexOf('"dimensionValuesDisplayData"');
    if (i < 0) return out;
    const j = html.indexOf('{', i);
    let d = 0, k = j, q = false;
    for (; k < html.length; k++) {
      const c = html[k];
      if (q) { if (c === '\\') k++; else if (c === '"') q = false; }
      else if (c === '"') q = true;
      else if (c === '{') d++;
      else if (c === '}' && --d === 0) break;
    }
    try {
      const o = JSON.parse(html.slice(j, k + 1));
      for (const a in o) if (ASIN_RE.test(a)) out.list.push({ asin: a, label: [].concat(o[a]).join(' / ') });
    } catch (e) { /* malformed block: no options */ }
    return out;
  }

  // twisterDimensionSlotsDefault response -> {asin: {price, avail}}; one "ASIN" segment per option.
  function parseSlots(text) {
    const out = {};
    for (const seg of text.split(/(?="ASIN"\s*:)/)) {
      const a = seg.match(/^"ASIN"\s*:\s*"(\w{10})"/), j = seg.match(/"twisterSlotJson"\s*:\s*(\{[^{}]*\})/);
      if (!a || !j) continue;
      try {
        const s = JSON.parse(j[1]);
        out[a[1]] = { price: typeof s.price === 'number' ? s.price : null, avail: s.isAvailable !== false };
      } catch (e) { /* skip */ }
    }
    return out;
  }

  // Record for one option of a listing; size from the option label, else the listing's title (flavor-only options).
  function buildOption(o, slot, parent) {
    const sizeSrc = parseSize(o.label) ? o.label : o.label + ' — ' + parent.title;
    const rec = buildItem(o.asin, sizeSrc, slot && slot.price != null ? '$' + slot.price : '', '', parent.page);
    rec.title = o.label + ' — ' + parent.title;
    rec.of = parent.asin; rec.ofTitle = parent.title; rec.img = '';
    return rec;
  }

  // ---- range filters: slider stops per unit system, v in oz / fl oz / dollars
  const stops = (unit, k, list) => list.map(n => ({ v: n * k, t: n + ' ' + unit }));
  const PRICE_STOPS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 60, 75, 100, 150, 200, 300, 500].map(n => ({ v: n, t: '$' + n }));
  const RANGES = [
    { key: 'wt', name: 'Weight',
      imp: [...stops('oz', 1, [1, 2, 4, 6, 8, 12]), ...stops('lb', 16, [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 35, 50, 100])],
      met: [...stops('g', 0.035274, [25, 50, 100, 150, 250, 350, 500, 750]), ...stops('kg', 35.274, [1, 1.5, 2, 3, 4, 5, 7.5, 10, 15, 25, 50])] },
    { key: 'vol', name: 'Volume',
      imp: [...stops('fl oz', 1, [1, 2, 4, 6, 8, 12, 16, 24]), ...stops('qt', 32, [1, 2, 3]), ...stops('gal', 128, [1, 1.5, 2, 3, 4, 5, 10, 20, 30, 55])],
      met: [...stops('ml', 0.033814, [25, 50, 100, 150, 250, 350, 500, 750]), ...stops('L', 33.814, [1, 1.5, 2, 3, 4, 5, 7.5, 10, 20, 40, 100, 200])] },
    { key: 'price', name: 'Price', imp: PRICE_STOPS, met: PRICE_STOPS },
  ];
  const SIZE_SLACK = 0.01; // 16.9 fl oz = 500 ml, 453 g = 1 lb

  // [min, max] values -> slider positions: 0 = no minimum, list.length + 1 = no maximum, else the nearest stop.
  function rangePos(list, [min, max]) {
    const near = v => 1 + list.reduce((b, s, i) => Math.abs(Math.log(s.v / v)) < Math.abs(Math.log(list[b].v / v)) ? i : b, 0);
    const hi = max == null ? list.length + 1 : near(max);
    return [min == null ? 0 : Math.min(near(min), hi - 1), hi];
  }

  // Slider positions -> [min, max] values, null = no limit.
  function rangeVals(list, [lo, hi]) {
    return [lo > 0 ? list[lo - 1].v : null, hi <= list.length ? list[hi - 1].v : null];
  }

  // Slider positions in words.
  function rangeText(list, [lo, hi]) {
    const a = lo > 0 && list[lo - 1].t, b = hi <= list.length && list[hi - 1].t;
    return a && b ? a + ' – ' + b : a ? a + ' or more' : b ? 'up to ' + b : 'any';
  }

  // Total size of a record: {oz, kind}; from price ÷ Amazon's unit price when the title has none; null if unknown.
  function itemSize(it) {
    const oz = it.sizeOz != null ? it.sizeOz : it.price != null && it.perOz ? it.price / it.perOz : null;
    const kind = it.kind || (parseSize(it.title) || {}).kind;
    return oz != null && kind ? { oz, kind } : null;
  }

  // Whether a record is inside the ranges; an unknown price or size passes.
  function inRanges(it, ranges) {
    const ok = (v, r, slack) => !r || ((r[0] == null || v >= r[0] * (1 - slack)) && (r[1] == null || v <= r[1] * (1 + slack)));
    const s = itemSize(it);
    return (it.price == null || ok(it.price, ranges.price, 0)) && (!s || ok(s.oz, ranges[s.kind], SIZE_SLACK));
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { RANGES, rangePos, rangeVals, rangeText, itemSize, inRanges, parseSize, parseUnitPrice, parsePrice, buildItem, findCards, readPage, fullImg, parseGallery, parseOptions, parseSlots, buildOption };
    return;
  }

  // ---- shared
  const WINDOW_URL = typeof AUP_TEST_WINDOW_URL !== 'undefined' ? AUP_TEST_WINDOW_URL : 'https://www.amazon.com/aup-pricing-window';
  const DP_URL = typeof AUP_TEST_DP_URL !== 'undefined' ? AUP_TEST_DP_URL : 'https://www.amazon.com/dp/';
  const HASH = '#aup-window=';
  const K_UI = 'aup_ui';
  const kData = id => 'aup_d_' + id, kState = id => 'aup_s_' + id, kIn = id => 'aup_in_' + id, kHover = id => 'aup_h_' + id;
  const kGo = id => 'aup_go_' + id, kGot = id => 'aup_got_' + id;
  const SLOT_URL = typeof AUP_TEST_SLOT_URL !== 'undefined' ? AUP_TEST_SLOT_URL : 'https://www.amazon.com/gp/product/ajax/twisterDimensionSlotsDefault';
  const SLOT_CHUNK = 5;
  const SLOT_GAP_MS = 400;
  const QUEUE_GAP_MS = 1500;
  const OPT_MODES = [['list', 'Opt click: show list'], ['cheaper', 'Opt click: add cheaper'], ['all', 'Opt click: add all']];
  const GO_WAIT_MS = 800;
  const BLINK_MS = 2400;
  const STALE_MS = 3 * 864e5;
  const SCAN_MS = 700;
  const UI_DEFAULT = { sortKey: 'perOz', sortDir: 1, filter: '', filterHistory: [], hideNonMatch: true, onlyPriced: false, paneMode: 'pics', optMode: 'list', units: 'imp', ranges: {}, w: 720, h: 480, x: null, y: null };
  const HIST_MAX = 25;
  const loadUi = () => Object.assign({}, UI_DEFAULT, GM_getValue(K_UI, {}));
  const COLS = [
    ['x', ''], ['pin', '📌'], ['pic', ''], ['title', 'Item'], ['price', 'Price'], ['sizeOz', 'Size'],
    ['perOz', '$/oz'], ['amzUnit', 'Amazon unit'], ['opts', 'Opt'], ['page', 'Pg'],
  ];

  const el = (tag, props, kids) => {
    const n = document.createElement(tag);
    if (props) for (const k in props) {
      if (k === 'class') n.className = props[k];
      else if (k === 'text') n.textContent = props[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    }
    (kids || []).forEach(c => c && n.appendChild(c));
    return n;
  };

  // Tab id in sessionStorage: survives navigation, dies with the tab.
  function tabId() {
    let id = sessionStorage.getItem('aup_id');
    if (!id) { id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); sessionStorage.setItem('aup_id', id); }
    return id;
  }

  // Normal Amazon tab: dormant until the window is open and running, then sends each page's results.
  function runTab() {
    const id = tabId();
    GM_registerMenuCommand('Show pricing window', () => openWindow(id));
    let observer = null, timer = 0, last = '', hoverOn = false, hot = '';
    const sendScan = () => {
      timer = 0;
      const recs = readPage();
      const json = JSON.stringify(recs);
      if (!recs.length || json === last) return;
      last = json;
      GM_setValue(kIn(id), { ts: Date.now(), items: recs });
    };
    const soon = () => { if (!timer) timer = setTimeout(sendScan, SCAN_MS); }; // throttle, not debounce: Amazon never stops mutating
    const onHover = e => {
      const card = e.target.closest && e.target.closest('[data-asin]');
      const asin = card && ASIN_RE.test(card.getAttribute('data-asin')) ? card.getAttribute('data-asin') : '';
      if (asin !== hot) { hot = asin; GM_setValue(kHover(id), asin); }
    };
    const apply = () => {
      const s = GM_getValue(kState(id), null);
      const open = !!(s && s.open), on = open && !!s.running;
      if (on && !observer) {
        last = '';
        observer = new MutationObserver(soon);
        observer.observe(document.documentElement, { childList: true, subtree: true });
        addEventListener('scroll', soon, { passive: true });
        sendScan();
      } else if (!on && observer) {
        observer.disconnect(); observer = null; clearTimeout(timer); timer = 0;
        removeEventListener('scroll', soon);
      }
      if (open !== hoverOn) {
        hoverOn = open;
        if (open) document.addEventListener('mouseover', onHover, { passive: true });
        else { document.removeEventListener('mouseover', onHover); hot = ''; }
      }
    };
    // Window asked to show a listing: scroll to and outline it if it is on this page; always answer.
    const goTo = v => {
      const hit = findCards().find(([a]) => a === v.asin);
      const card = hit && hit[1];
      GM_setValue(kGot(id), { asin: v.asin, ts: v.ts, found: !!card });
      if (!card) return;
      card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const o = card.style.outline, off = card.style.outlineOffset;
      card.style.outline = '3px solid #89b4fa'; card.style.outlineOffset = '2px';
      setTimeout(() => { card.style.outline = o; card.style.outlineOffset = off; }, 2000);
    };
    GM_addValueChangeListener(kGo(id), (k, o, v, remote) => { if (remote && v && document.readyState !== 'loading') goTo(v); });
    GM_addValueChangeListener(kState(id), () => { if (document.readyState !== 'loading') apply(); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });
    else apply();
  }

  // Opens (or reloads and focuses) this tab's pricing window; falls back to an on-page button if the popup is blocked.
  function openWindow(id) {
    gcStale(id);
    const ui = loadUi();
    const feat = 'popup,width=' + ui.w + ',height=' + ui.h + (ui.x != null ? ',left=' + ui.x + ',top=' + ui.y : '');
    let w = null;
    try { w = window.open(WINDOW_URL + HASH + id, 'aup-' + id, feat); } catch (e) { console.warn('[Amazon Unit Price] window.open failed', e); }
    if (!w) return offerButton(id);
    try { w.focus(); } catch (e) { /* focus is best effort */ }
  }

  // On-page button that opens the window from a real click.
  function offerButton(id) {
    const old = document.getElementById('aup-offer');
    if (old) old.remove();
    const b = el('button', { id: 'aup-offer', text: 'Open pricing window', title: 'The browser blocked the popup from the menu; click to open it' });
    Object.assign(b.style, {
      position: 'fixed', zIndex: '2147483000', right: '16px', bottom: '16px', padding: '8px 14px',
      background: '#1e1e2e', color: '#cdd6f4', border: '1px solid #89b4fa', borderRadius: '6px',
      font: '13px system-ui, sans-serif', cursor: 'pointer',
    });
    b.addEventListener('click', () => { b.remove(); openWindow(id); });
    document.body.appendChild(b);
    setTimeout(() => b.remove(), 15000);
  }

  // Deletes data of other tabs untouched for STALE_MS (closed tabs leave their keys behind).
  function gcStale(keep) {
    const now = Date.now();
    for (const k of GM_listValues()) {
      if (!k.startsWith('aup_s_')) continue;
      const id = k.slice(6), s = GM_getValue(k, null);
      if (id === keep || (s && now - s.ts < STALE_MS)) continue;
      [kData(id), kState(id), kIn(id), kHover(id), kGo(id), kGot(id)].forEach(key => GM_deleteValue(key));
    }
  }

  // ---- window side
  const CSS = `
    html,body{margin:0;height:100%;background:#1e1e2e;color:#cdd6f4;font:12px/1.35 system-ui,sans-serif}
    body{display:flex;flex-direction:column}
    .aup-head{display:flex;align-items:center;gap:8px;padding:6px 8px;background:#313244}
    .aup-status{flex:1}
    button{background:#45475a;color:#cdd6f4;border:0;border-radius:4px;padding:3px 10px;cursor:pointer;font:inherit}
    button:hover{background:#585b70}
    .aup-run{min-width:72px;font-weight:600}
    .aup-run.paused{background:#a6e3a1;color:#1e1e2e}
    .aup-run.running{background:#f9e2af;color:#1e1e2e}
    .aup-close{background:none;color:#f38ba8;font-size:15px;padding:0 6px}
    .aup-tools{display:flex;gap:8px;align-items:center;padding:6px 8px;position:relative}
    .aup-hist-btn{padding:3px 7px}
    .aup-menu{position:absolute;top:100%;left:8px;min-width:280px;max-width:90vw;max-height:260px;overflow:auto;z-index:5;
      background:#313244;border:1px solid #45475a;border-radius:4px;box-shadow:0 4px 14px rgba(0,0,0,.4)}
    .aup-menu div{display:flex;align-items:center;gap:6px;padding:4px 8px;cursor:pointer}
    .aup-menu div:hover{background:#45475a}
    .aup-menu span{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .aup-menu .aup-empty{color:#6c7086;cursor:default}
    .aup-tools input[type=text]{flex:1;background:#313244;color:#cdd6f4;border:1px solid #45475a;border-radius:4px;padding:3px 6px;font:inherit}
    input[type=checkbox]{accent-color:#89b4fa}
    .aup-tools label,.aup-tools>button{white-space:nowrap}
    .aup-tools>button.on{background:#89b4fa;color:#1e1e2e}
    .aup-ranges{position:absolute;top:100%;right:8px;width:360px;max-width:calc(100vw - 40px);box-sizing:border-box;padding:10px 12px;z-index:5;
      background:#313244;border:1px solid #45475a;border-radius:4px;box-shadow:0 4px 14px rgba(0,0,0,.4)}
    .aup-rtop,.aup-rlabel{display:flex;align-items:center;gap:6px}
    .aup-rtop{margin-bottom:10px}
    .aup-rtop .aup-gap,.aup-rlabel b{flex:1}
    .aup-rtop .on{background:#89b4fa;color:#1e1e2e}
    .aup-rlabel .aup-x{visibility:hidden}
    .aup-rlabel.on .aup-x{visibility:visible}
    .aup-rlabel.on span{color:#89b4fa}
    .aup-slide{position:relative;height:22px;margin-bottom:8px}
    .aup-track,.aup-fill{position:absolute;top:9px;height:4px;border-radius:2px}
    .aup-track{left:7px;right:7px;background:#45475a}
    .aup-fill{top:0;background:#6c7086}
    .aup-rlabel.on+.aup-slide .aup-fill{background:#89b4fa}
    .aup-slide input{position:absolute;inset:0;width:100%;height:22px;margin:0;background:none;pointer-events:none;-webkit-appearance:none;appearance:none}
    .aup-slide input::-webkit-slider-runnable-track{background:none}
    .aup-slide input::-moz-range-track{background:none}
    .aup-slide input::-webkit-slider-thumb{-webkit-appearance:none;pointer-events:auto;width:14px;height:14px;border:0;border-radius:50%;background:#cdd6f4;cursor:pointer}
    .aup-slide input::-moz-range-thumb{pointer-events:auto;width:14px;height:14px;border:0;border-radius:50%;background:#cdd6f4;cursor:pointer}
    .aup-slide input:focus-visible{outline:1px solid #89b4fa}
    .aup-scroll{flex:1;overflow:auto;min-height:0;scroll-padding-top:30px}
    table{border-collapse:collapse;width:100%}
    th{position:sticky;top:0;background:#313244;text-align:left;padding:4px 6px;cursor:pointer;white-space:nowrap}
    td{padding:3px 6px;border-top:1px solid #313244;vertical-align:top}
    td.n{text-align:right;white-space:nowrap}
    td a{color:#cdd6f4;text-decoration:none}
    td a:hover{color:#89b4fa;text-decoration:underline}
    .aup-x{background:none;color:#f38ba8;padding:0 4px}
    .aup-warn{color:#f9e2af}
    .aup-dim{color:#6c7086}
    tr.aup-miss td,tr.aup-miss td a{color:#6c7086}
    tr.aup-miss td{background:rgba(243,139,168,.07)}
    tr.aup-miss td:nth-child(4){box-shadow:inset 3px 0 #f38ba8}
    tr.aup-hot td{background:#45475a}
    tr.aup-hot td:nth-child(4){box-shadow:inset 3px 0 #89b4fa}
    .aup-pin{background:none;padding:0 4px;filter:grayscale(1);opacity:.35}
    .aup-pin:hover{background:#45475a;opacity:.8}
    .aup-pin.on{filter:none;opacity:1}
    tr.aup-pinned td{background:rgba(249,226,175,.08)}
    .aup-pic{background:none;padding:0 4px;font-size:13px}
    .aup-pic:hover{background:#45475a}
    tr.aup-shown td{background:#313244}
    @keyframes aup-blink{0%,100%{background:transparent;color:#6c7086}50%{background:#f9e2af;color:#1e1e2e}}
    td.aup-blink{animation:aup-blink .6s ease-in-out 4;font-weight:700}
    .aup-view{flex:0 0 55%;min-height:160px;display:flex;flex-direction:column;background:#11111b;border-top:2px solid #45475a}
    .aup-vhead{display:flex;align-items:center;gap:8px;padding:6px 8px;background:#313244}
    .aup-vhead a{flex:1;color:#cdd6f4;text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .aup-vhead a:hover{color:#89b4fa}
    .aup-stage{flex:1;min-height:0;position:relative;display:flex;align-items:center;justify-content:center;padding:8px 44px}
    .aup-big{max-width:100%;max-height:100%;object-fit:contain;background:#fff;border-radius:4px}
    .aup-nav{position:absolute;top:50%;transform:translateY(-50%);font-size:22px;padding:10px 12px;background:#45475acc}
    .aup-prev{left:6px}.aup-next{right:6px}
    .aup-frame{flex:1;min-height:0;width:100%;border:0;background:#fff;display:none}
    .aup-page .aup-frame{display:block}
    .aup-page .aup-stage,.aup-page .aup-strip,.aup-page .aup-picinfo{display:none!important}
    .aup-tab.on{background:#89b4fa;color:#1e1e2e}
    .aup-opt{padding:0 6px;min-width:22px}
    .aup-good{color:#a6e3a1}
    .aup-bad{color:#f38ba8}
    select.aup-mode{background:#313244;color:#cdd6f4;border:1px solid #45475a;border-radius:4px;padding:2px 4px;font:inherit}
    .aup-optbox{display:none;flex:1;min-height:0;overflow:auto;flex-direction:column;padding:6px 8px;gap:6px}
    .aup-optview .aup-optbox{display:flex}
    .aup-optview .aup-stage,.aup-optview .aup-strip,.aup-optview .aup-picinfo{display:none!important}
    .aup-optbar{display:flex;align-items:center;gap:8px}
    .aup-optbar span{flex:1}
    button:disabled{opacity:.45;cursor:default}
    .aup-strip{display:flex;gap:6px;padding:6px 8px;overflow-x:auto;background:#181825}
    .aup-strip img{height:48px;width:48px;object-fit:contain;background:#fff;border-radius:3px;cursor:pointer;opacity:.6;border:2px solid transparent}
    .aup-strip img.on{opacity:1;border-color:#89b4fa}
    .aup-ver{color:#6c7086;font-size:11px;text-align:right;padding:2px 8px}
  `;

  // Pricing window: replaces the placeholder page with the table; merges what the tab sends while running.
  function runWindow(id) {
    window.stop();
    let ui = loadUi();
    const data = GM_getValue(kData(id), null) || { items: {}, removed: {} };
    data.opts = data.opts || {};
    data.pinned = data.pinned || {};
    let running = false;
    const saveUi = () => GM_setValue(K_UI, ui);
    const saveData = () => GM_setValue(kData(id), data);
    const setState = open => GM_setValue(kState(id), { open, running: open && running, ts: Date.now() });

    let root = document.documentElement;
    if (!root) { root = document.createElement('html'); document.appendChild(root); }
    root.replaceChildren(document.createElement('head'), document.createElement('body'));
    GM_addStyle(CSS);

    const runBtn = el('button', { class: 'aup-run', onclick: () => { running = !running; setState(true); render(); } });
    const status = el('span', { class: 'aup-status' });
    const filterIn = el('input', { type: 'text', placeholder: 'Filter title: words to require, -word to exclude' });
    filterIn.value = ui.filter;
    filterIn.addEventListener('input', () => { ui.filter = filterIn.value; saveUi(); render(); });
    filterIn.addEventListener('change', () => { remember(filterIn.value); saveUi(); });
    const histBtn = el('button', { class: 'aup-hist-btn', text: '▾', title: 'Recent filters', onclick: () => toggleMenu() });
    let menu = null;

    // Puts a filter at the top of the recent list.
    function remember(f) {
      f = (f || '').trim();
      if (!f) return;
      ui.filterHistory = [f].concat((ui.filterHistory || []).filter(x => x !== f)).slice(0, HIST_MAX);
    }

    function setFilter(f) {
      filterIn.value = ui.filter = f;
      remember(f); saveUi(); render();
    }

    // Opens/closes the recent-filters list under the filter box.
    function toggleMenu(force) {
      const open = force !== undefined ? force : !menu;
      if (menu) { menu.remove(); menu = null; }
      if (!open) return;
      const hist = ui.filterHistory || [];
      menu = el('div', { class: 'aup-menu' }, hist.length ? hist.map(f => el('div', {
        title: f,
        onclick: () => { toggleMenu(false); setFilter(f); filterIn.focus(); },
      }, [
        el('span', { text: f }),
        el('button', { class: 'aup-x', text: '✕', title: 'Forget this filter', onclick: e => {
          e.stopPropagation();
          ui.filterHistory = hist.filter(x => x !== f); saveUi(); toggleMenu(true);
        } }),
      ])) : [el('div', { class: 'aup-empty', text: 'No saved filters yet' })]);
      histBtn.parentElement.appendChild(menu);
    }
    document.addEventListener('mousedown', e => {
      if (menu && !menu.contains(e.target) && e.target !== histBtn) toggleMenu(false);
      if (rangeBox && !rangeBox.contains(e.target) && e.target !== rangeBtn) toggleRanges(false);
    });
    document.addEventListener('keydown', e => {
      if (e.target.type === 'range' && e.key.startsWith('Arrow')) return;
      if (e.key === 'Escape' && rangeBox) toggleRanges(false);
      else if (view) {
        if (e.key === 'Escape') closePics();
        else if (e.key === 'ArrowLeft' && view.m === 'pics') view.set(view.i - 1);
        else if (e.key === 'ArrowRight' && view.m === 'pics') view.set(view.i + 1);
        else return;
        e.preventDefault();
      } else if (e.key === 'Escape' && menu) toggleMenu(false);
    });

    // ---- size/price ranges
    const rangeBtn = el('button', { text: 'Size / price ▾', onclick: () => toggleRanges() });
    let rangeBox = null, rangeNote = null;
    const rangeOf = key => ui.ranges[key] || [null, null];
    const rangeOn = key => rangeOf(key).some(v => v != null);
    function setRange(key, vals) {
      ui.ranges = Object.assign({}, ui.ranges, { [key]: vals });
      saveUi(); render();
    }

    // Moves the ranges to the nearest stops of the other unit system.
    function setUnits(u) {
      ui.units = u;
      const next = {};
      for (const r of RANGES) next[r.key] = rangeVals(r[u], rangePos(r[u], rangeOf(r.key)));
      ui.ranges = next;
      saveUi(); render(); toggleRanges(true);
    }

    // One labelled double-ended slider.
    function rangeRow(r) {
      const list = r[ui.units], end = list.length + 1;
      const text = el('span');
      const fill = el('div', { class: 'aup-fill' });
      const thumb = side => el('input', { type: 'range', min: 0, max: end, step: 1, 'aria-label': r.name + ' ' + side });
      const lo = thumb('minimum'), hi = thumb('maximum');
      const label = el('div', { class: 'aup-rlabel' }, [
        el('b', { text: r.name }), text,
        el('button', { class: 'aup-x', text: '✕', title: 'Any ' + r.name.toLowerCase(), onclick: () => { setRange(r.key, [null, null]); sync(); } }),
      ]);
      const sync = () => {
        const pos = rangePos(list, rangeOf(r.key)), words = rangeText(list, pos);
        lo.value = pos[0]; hi.value = pos[1];
        lo.setAttribute('aria-valuetext', pos[0] ? list[pos[0] - 1].t : 'no minimum');
        hi.setAttribute('aria-valuetext', pos[1] < end ? list[pos[1] - 1].t : 'no maximum');
        fill.style.left = pos[0] / end * 100 + '%'; fill.style.right = (1 - pos[1] / end) * 100 + '%';
        text.textContent = words;
        label.classList.toggle('on', rangeOn(r.key));
      };
      const move = isLo => {
        const a = isLo ? Math.min(+lo.value, +hi.value - 1) : +lo.value;
        const b = isLo ? +hi.value : Math.max(+hi.value, +lo.value + 1);
        setRange(r.key, rangeVals(list, [a, b])); sync();
      };
      lo.addEventListener('input', () => move(true));
      hi.addEventListener('input', () => move(false));
      sync();
      return el('div', {}, [label, el('div', { class: 'aup-slide' }, [el('div', { class: 'aup-track' }, [fill]), lo, hi])]);
    }

    // Opens/closes (or rebuilds) the ranges drop-down.
    function toggleRanges(force) {
      const open = force !== undefined ? force : !rangeBox;
      if (rangeBox) { rangeBox.remove(); rangeBox = rangeNote = null; }
      if (!open) return;
      const unit = (u, t) => el('button', { class: ui.units === u ? 'on' : '', text: t, onclick: () => setUnits(u) });
      rangeNote = el('div', { class: 'aup-dim' });
      rangeBox = el('div', { class: 'aup-ranges' }, [
        el('div', { class: 'aup-rtop' }, [
          unit('imp', 'lb / gal'), unit('met', 'kg / L'), el('span', { class: 'aup-gap' }),
          el('button', { text: 'Reset', title: 'Any weight, volume and price', onclick: () => { ui.ranges = {}; saveUi(); render(); toggleRanges(true); } }),
        ]),
        ...RANGES.map(rangeRow), rangeNote,
      ]);
      rangeBtn.parentElement.appendChild(rangeBox);
      showRangeState();
    }

    // Button highlight + tooltip, and the count line in the drop-down.
    function showRangeState() {
      const on = RANGES.filter(r => rangeOn(r.key));
      rangeBtn.className = on.length ? 'on' : '';
      rangeBtn.title = on.length ? on.map(r => r.name + ': ' + rangeText(r[ui.units], rangePos(r[ui.units], rangeOf(r.key)))).join('\n') : 'Limit weight, volume and price';
      if (!rangeNote) return;
      const all = Object.values(data.items);
      const out = all.filter(it => !data.pinned[it.asin] && !inRanges(it, ui.ranges)).length, unknown = all.filter(it => !itemSize(it)).length;
      rangeNote.textContent = out + ' of ' + all.length + ' out of range' + (unknown ? ' · ' + unknown + ' of unknown size (only price applies)' : '');
    }

    // ---- picture viewer + jump to the listing in the tab
    const products = {}, slotCache = {};
    let view = null, goTimer = 0, goTs = 0, goRow = '', blink = null;

    // Fetches a listing's product page once: its pictures, and its option list (kept in data.opts).
    function loadProduct(asin) {
      if (!products[asin]) products[asin] = fetch(DP_URL + asin, { credentials: 'include' })
        .then(r => r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status)))
        .then(html => {
          const opts = parseOptions(html);
          data.opts[asin] = opts; saveData(); render();
          return { pics: parseGallery(html), opts };
        })
        .catch(e => { delete products[asin]; throw e; });
      return products[asin];
    }

    // Prices of all options of a listing, SLOT_CHUNK per request (Amazon returns nothing for 17 at once).
    function loadSlots(asin, o) {
      if (slotCache[asin]) return slotCache[asin];
      return slotCache[asin] = (async () => {
        const got = {}, asins = o.list.map(x => x.asin), enc = encodeURIComponent;
        for (let s = 0; s < asins.length; s += SLOT_CHUNK) {
          const list = asins.slice(s, s + SLOT_CHUNK);
          const q = 'isDimensionSlotsAjax=1&vs=1&asinList=' + list.join(',') + '&asin=' + list[0]
            + '&productTypeDefinition=' + enc(o.ptd) + '&productGroupId=' + enc(o.pgid) + '&parentAsin=' + enc(o.parent)
            + '&deviceType=web&showFancyPrice=false&twisterFlavor=twisterPlusDesktopConfigurator';
          const r = await fetch(SLOT_URL + '?' + q, { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          Object.assign(got, parseSlots(await r.text()));
          if (s + SLOT_CHUNK < asins.length) await new Promise(res => setTimeout(res, SLOT_GAP_MS));
        }
        return got;
      })().catch(e => { delete slotCache[asin]; throw e; });
    }

    // Other options of a listing, or null when its product page has not been read.
    function otherOpts(asin) {
      const o = data.opts[asin];
      return o ? o.list.filter(x => x.asin !== asin) : null;
    }

    // Overlay with the listing's pictures: search picture first, the product page's gallery when it arrives.
    function showPics(it, startMode) {
      closePics();
      const big = el('img', { class: 'aup-big', alt: it.title });
      const count = el('span', { class: 'aup-dim aup-picinfo' });
      const note = el('span', { class: 'aup-dim aup-picinfo' });
      const strip = el('div', { class: 'aup-strip' });
      const prev = el('button', { class: 'aup-nav aup-prev', text: '‹', title: 'Previous (←)', onclick: () => v.set(v.i - 1) });
      const next = el('button', { class: 'aup-nav aup-next', text: '›', title: 'Next (→)', onclick: () => v.set(v.i + 1) });
      const stage = el('div', { class: 'aup-stage' }, [prev, big, next]);
      const frame = el('iframe', { class: 'aup-frame', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox' });
      const optBox = el('div', { class: 'aup-optbox' });
      const tabs = {
        pics: el('button', { class: 'aup-tab', text: '🖼 Pictures', title: 'Pictures (← →)', onclick: () => v.mode('pics') }),
        page: el('button', { class: 'aup-tab', text: '📄 Full listing', title: 'The whole product page', onclick: () => v.mode('page') }),
        opts: el('button', { class: 'aup-tab', text: '☰ Options', title: "This listing's other sizes/flavors with prices", onclick: () => v.mode('opts') }),
      };
      if (it.of) tabs.opts.style.display = 'none';
      const box = el('div', { class: 'aup-view' }, [
        el('div', { class: 'aup-vhead' }, [
          el('a', { href: 'https://www.amazon.com/dp/' + it.asin, target: '_blank', rel: 'noopener', text: it.title, title: it.title }),
          note, count, tabs.pics, tabs.page, tabs.opts,
          el('button', { class: 'aup-close', text: '✕', title: 'Close (Esc)', onclick: () => closePics() }),
        ]),
        stage, strip, frame, optBox,
      ]);
      stage.addEventListener('click', e => { if (e.target === stage) closePics(); });
      const v = view = { asin: it.asin, i: 0, pics: [], box };
      v.set = i => {
        const n = v.pics.length;
        if (!n) return;
        v.i = (i % n + n) % n;
        const p = v.pics[v.i];
        big.onerror = () => { big.onerror = null; if (p.small && big.src !== p.small) big.src = p.small; };
        big.src = p.big;
        count.textContent = n > 1 ? (v.i + 1) + ' / ' + n : '';
        prev.style.display = next.style.display = n > 1 ? '' : 'none';
        [...strip.children].forEach((t, k) => t.classList.toggle('on', k === v.i));
      };
      v.load = pics => {
        v.pics = pics;
        strip.replaceChildren(...(pics.length > 1 ? pics.map((p, k) => el('img', { src: p.small, onclick: () => v.set(k) })) : []));
        strip.style.display = pics.length > 1 ? '' : 'none';
        big.style.display = pics.length ? '' : 'none';
        prev.style.display = next.style.display = pics.length > 1 ? '' : 'none';
        v.set(0);
      };
      let fetched = false, optsShown = false;
      // Pictures, the whole product page in a sandboxed frame (no top navigation), or the options list; pics/page remembered.
      v.mode = m => {
        v.m = m;
        if (m !== 'opts') { ui.paneMode = m; saveUi(); }
        box.classList.toggle('aup-page', m === 'page');
        box.classList.toggle('aup-optview', m === 'opts');
        for (const k in tabs) tabs[k].classList.toggle('on', k === m);
        if (m === 'page' && !frame.src) frame.src = DP_URL + it.asin;
        if (m === 'pics' && !fetched) { fetched = true; fetchPics(); }
        if (m === 'opts' && !optsShown) { optsShown = true; showOptList(it, optBox, v); }
      };
      const fetchPics = () => {
        note.textContent = 'loading pictures…';
        loadProduct(it.asin).then(({ pics }) => {
          if (view !== v) return;
          if (pics.length) { note.textContent = ''; v.load(pics); }
          else note.textContent = it.img ? 'only the search picture (product page had no gallery)' : 'no pictures found';
        }, e => {
          if (view !== v) return;
          note.textContent = (it.img ? 'only the search picture' : 'no pictures') + ' (product page: ' + e.message + ')';
        });
      };
      v.load(it.img ? [{ big: fullImg(it.img), small: it.img }] : []);
      document.body.insertBefore(box, document.querySelector('.aup-ver'));
      v.mode(startMode || (ui.paneMode === 'page' ? 'page' : 'pics'));
      markShown();
      if (rowOf[it.asin]) rowOf[it.asin].scrollIntoView({ block: 'nearest' });
    }

    const canAdd = (r, it) => r.asin !== it.asin && !data.items[r.asin] && !data.removed[r.asin] && r.price != null;
    const isCheaper = (r, it) => canAdd(r, it) && it.perOz != null && r.perOz != null && r.perOz < it.perOz;
    function addRecs(list) {
      for (const r of list) { r.seen = Date.now(); data.items[r.asin] = r; }
      if (list.length) { saveData(); render(); }
    }

    // Opt-click queue (modes cheaper/all): one listing at a time, QUEUE_GAP_MS apart; qState[asin] = wait|run|{added}|{err}.
    const queue = [], qState = {};
    let qBusy = false;
    function enqueue(it) {
      if (qState[it.asin] === 'wait' || qState[it.asin] === 'run') return;
      qState[it.asin] = 'wait';
      queue.push({ asin: it.asin, mode: ui.optMode });
      render(); pump();
    }
    async function pump() {
      if (qBusy) return;
      qBusy = true;
      while (queue.length) {
        const { asin, mode } = queue.shift();
        const it = data.items[asin];
        if (!it) { delete qState[asin]; continue; }
        qState[asin] = 'run'; render();
        try {
          const o = data.opts[asin] || (await loadProduct(asin)).opts;
          let pick = [];
          if (o.list.some(x => x.asin !== asin)) {
            const slots = await loadSlots(asin, o);
            pick = o.list.map(x => buildOption(x, slots[x.asin], it)).filter(r => mode === 'all' ? canAdd(r, it) : isCheaper(r, it));
          }
          addRecs(pick);
          qState[asin] = { added: pick.length, mode };
        } catch (e) {
          qState[asin] = { err: e.message };
        }
        render();
        if (queue.length) await new Promise(r => setTimeout(r, QUEUE_GAP_MS));
      }
      qBusy = false;
      render();
    }

    // Options view: every option with price, $/oz and stock; adds all, or only those cheaper than this listing.
    async function showOptList(it, box, v) {
      const msg = t => box.replaceChildren(el('div', { class: 'aup-dim', text: t }));
      msg('loading options…');
      let o = data.opts[it.asin];
      try { if (!o) o = (await loadProduct(it.asin)).opts; } catch (e) { return msg('Could not read the product page (' + e.message + ').'); }
      if (view !== v) return;
      if (!o.list.some(x => x.asin !== it.asin)) return msg('This listing has no other options.');
      msg('loading prices for ' + o.list.length + ' options…');
      let slots;
      try { slots = await loadSlots(it.asin, o); } catch (e) { slots = null; }
      if (view !== v) return;
      const draw = () => {
        const recs = o.list.map(x => buildOption(x, slots && slots[x.asin], it));
        recs.sort((a, b) => (a.perOz ?? 1e9) - (b.perOz ?? 1e9) || a.title.localeCompare(b.title));
        const addable = r => canAdd(r, it), cheaper = r => isCheaper(r, it);
        const all = recs.filter(addable), cheap = recs.filter(cheaper);
        const add = list => { addRecs(list); draw(); };
        const rows = recs.map(r => {
          const sl = slots && slots[r.asin];
          const state = r.asin === it.asin ? ['this listing', 'aup-dim']
            : data.items[r.asin] ? ['in list', 'aup-dim']
            : data.removed[r.asin] ? ['removed', 'aup-dim']
            : !slots ? ['price unavailable', 'aup-dim']
            : !sl ? ['no price', 'aup-dim']
            : !sl.avail || r.price == null ? ['out of stock', 'aup-dim']
            : cheaper(r) ? ['cheaper', 'aup-good'] : ['', ''];
          return el('tr', {}, [
            el('td', { text: r.title.split(' — ')[0] }),
            el('td', { class: 'n', text: money(r.price, 2) }),
            el('td', { class: 'n', text: r.size }),
            el('td', { class: 'n', text: r.perOz != null ? money(r.perOz, 3) + (r.kind === 'vol' ? ' fl' : '') : '' }),
            el('td', { class: state[1], text: state[0] }),
          ]);
        });
        const noBase = it.perOz == null;
        const btn = (text, list, title) => {
          const b = el('button', { text, title, onclick: () => add(list) });
          b.disabled = !list.length;
          return b;
        };
        box.replaceChildren(
          el('div', { class: 'aup-optbar' }, [
            el('span', { class: 'aup-dim', text: (o.list.length - 1) + ' other options' + (slots ? '' : ' — prices could not be loaded') }),
            btn('Add all (' + all.length + ')', all, 'Add every priced option not already in the list'),
            btn('Add cheaper (' + cheap.length + ')', cheap, noBase ? 'This listing has no $/oz to compare with' : 'Add options cheaper per oz than this listing (' + money(it.perOz, 3) + ')'),
          ]),
          el('table', {}, [
            el('thead', {}, [el('tr', {}, ['Option', 'Price', 'Size', '$/oz', ''].map(t => el('th', { text: t })))]),
            el('tbody', {}, rows),
          ]),
        );
      };
      draw();
    }

    function closePics() {
      if (view) { view.box.remove(); view = null; markShown(); }
    }

    function markShown() {
      document.querySelectorAll('tr.aup-shown').forEach(r => r.classList.remove('aup-shown'));
      const r = view && rowOf[view.asin];
      if (r) r.classList.add('aup-shown');
    }

    // Asks the tab to scroll to the listing; no "found" answer in GO_WAIT_MS -> blink its page number.
    function jumpTo(asin, row) {
      goTs = Date.now(); goRow = row || asin;
      GM_setValue(kGo(id), { asin, ts: goTs });
      clearTimeout(goTimer);
      goTimer = setTimeout(() => blinkPage(goRow), GO_WAIT_MS);
    }
    GM_addValueChangeListener(kGot(id), (k, o, v, remote) => {
      if (!remote || !v || v.ts !== goTs) return;
      clearTimeout(goTimer);
      if (!v.found) blinkPage(goRow);
    });

    function blinkPage(asin) {
      blink = { asin, t: Date.now() };
      applyBlink();
    }

    // (Re)applies the page-number blink, resuming mid-animation after a re-render.
    function applyBlink() {
      const r = blink && rowOf[blink.asin];
      if (!r || !r.isConnected) return;
      const age = Date.now() - blink.t;
      if (age > BLINK_MS) { blink = null; return; }
      const td = r.querySelector('.aup-pg');
      td.classList.remove('aup-blink');
      void td.offsetWidth;
      td.style.animationDelay = -age + 'ms';
      td.classList.add('aup-blink');
    }
    const hideChk = el('input', { type: 'checkbox' });
    hideChk.checked = ui.hideNonMatch;
    hideChk.addEventListener('change', () => { ui.hideNonMatch = hideChk.checked; saveUi(); render(); });
    const onlyChk = el('input', { type: 'checkbox' });
    onlyChk.checked = ui.onlyPriced;
    onlyChk.addEventListener('change', () => { ui.onlyPriced = onlyChk.checked; saveUi(); render(); });
    const modeSel = el('select', { class: 'aup-mode', title: 'What clicking a ? or option count does.\nShow list: count, then open the options list.\nAdd cheaper / Add all: queue the listing; options cheaper than it (or all new ones) are added by themselves.' },
      OPT_MODES.map(([v, t]) => el('option', { value: v, text: t })));
    modeSel.value = ui.optMode;
    modeSel.addEventListener('change', () => { ui.optMode = modeSel.value; saveUi(); render(); });
    const rowOf = {};
    let hot = '';
    const headCells = {};
    const tr = el('tr');
    for (const [key, label] of COLS) {
      const th = el('th', { text: label });
      if (label) th.addEventListener('click', () => {
        ui.sortDir = ui.sortKey === key ? -ui.sortDir : 1; ui.sortKey = key; saveUi(); render();
      });
      headCells[key] = th; tr.appendChild(th);
    }
    const tbody = el('tbody');
    document.body.append(
      el('div', { class: 'aup-head' }, [
        runBtn, status,
        el('button', { text: 'Clear', title: 'Forget all collected and removed listings for this tab; pinned ones stay', onclick: clearAll }),
        el('button', { class: 'aup-close', text: '✕', title: 'Close (data is kept until the Amazon tab is closed)', onclick: () => window.close() }),
      ]),
      el('div', { class: 'aup-tools' }, [
        filterIn, histBtn, rangeBtn,
        el('label', { title: 'Off: non-matching rows stay, dimmed with a red edge' }, [hideChk, document.createTextNode(' hide non-matches')]),
        el('label', {}, [onlyChk, document.createTextNode(' only with $/oz')]),
        modeSel,
      ]),
      el('div', { class: 'aup-scroll' }, [el('table', {}, [el('thead', {}, [tr]), tbody])]),
      el('div', { class: 'aup-ver', text: 'v' + GM_info.script.version }),
    );

    function merge(recs) {
      if (!running) return;
      let changed = false;
      for (const rec of recs || []) {
        if (data.removed[rec.asin]) continue;
        const old = data.items[rec.asin];
        rec.seen = old ? old.seen : Date.now();
        if (!old || JSON.stringify(old) !== JSON.stringify(rec)) { data.items[rec.asin] = rec; changed = true; }
      }
      if (changed) { saveData(); render(); }
    }

    function clearAll() {
      const pins = Object.keys(data.items).filter(a => data.pinned[a]);
      if (!confirm('Forget all collected listings (and the ones you removed) for this tab?' + (pins.length ? '\n' + pins.length + ' pinned will stay.' : ''))) return;
      const keep = o => Object.fromEntries(pins.filter(a => a in o).map(a => [a, o[a]]));
      data.items = keep(data.items); data.opts = keep(data.opts); data.pinned = keep(data.pinned); data.removed = {};
      for (const a in products) if (!data.opts[a]) delete products[a];
      for (const a in qState) if (!data.items[a] && qState[a] !== 'run' && qState[a] !== 'wait') delete qState[a];
      saveData(); render();
    }

    // Pinned listings survive Clear and ignore the filters.
    function togglePin(asin) {
      if (data.pinned[asin]) delete data.pinned[asin]; else data.pinned[asin] = 1;
      saveData(); render();
    }

    function removeItem(asin) {
      data.removed[asin] = 1; delete data.items[asin]; delete data.pinned[asin];
      saveData(); render();
    }

    // Title filter: all plain words required, -words excluded.
    function matchesText(it) {
      const t = it.title.toLowerCase();
      for (const w of ui.filter.toLowerCase().split(/\s+/).filter(Boolean)) {
        if (w[0] === '-' && w.length > 1) { if (t.includes(w.slice(1))) return false; }
        else if (!t.includes(w)) return false;
      }
      return true;
    }

    // Highlights the row of the listing hovered in the Amazon tab.
    function applyHot() {
      document.querySelectorAll('tr.aup-hot').forEach(r => r.classList.remove('aup-hot'));
      const r = hot && rowOf[hot];
      if (r && r.isConnected) { r.classList.add('aup-hot'); r.scrollIntoView({ block: 'nearest' }); }
    }

    const money = (v, d) => v == null ? '' : '$' + v.toFixed(d);

    // Opt cell: ? (click to read the product page), – (none), or the number of other options (click: options view).
    function optCell(it) {
      if (it.of) return el('td');
      const q = qState[it.asin];
      if (q === 'wait') return el('td', { class: 'n aup-dim', text: '⏳', title: 'Queued' });
      if (q === 'run') return el('td', { class: 'n aup-dim', text: '…', title: 'Reading options' });
      const others = otherOpts(it.asin);
      const auto = ui.optMode !== 'list';
      if (q && q.err) return el('td', { class: 'n' }, [el('button', { class: 'aup-opt aup-bad', text: '!', title: 'Failed: ' + q.err + '\nClick to retry', onclick: () => enqueue(it) })]);
      if (!others) return el('td', { class: 'n' }, [el('button', { class: 'aup-opt', text: '?',
        title: auto ? 'Queue: ' + (ui.optMode === 'all' ? 'add all its new options' : 'add its options cheaper than it') : "Count this listing's other options (reads its product page)",
        onclick: e => {
          if (ui.optMode !== 'list') return enqueue(it);
          const b = e.currentTarget; b.textContent = '…';
          loadProduct(it.asin).catch(err => { b.textContent = '!'; b.title = 'Product page: ' + err.message; });
        } })]);
      if (!others.length) return el('td', { class: 'n aup-dim', text: '–', title: 'No other options' });
      const done = q && q.added != null ? (q.added ? ' +' + q.added : ' +0') : '';
      const b = el('button', { class: 'aup-opt' + (q && q.added ? ' aup-good' : ''), text: others.length + done,
        title: others.map(x => x.label).join('\n')
          + (q && q.added != null ? '\n\nAdded ' + q.added + (q.mode === 'all' ? ' new' : ' cheaper') + ' option(s)' : '')
          + '\n\nClick: ' + (auto ? 'queue (' + (ui.optMode === 'all' ? 'add all new' : 'add cheaper') + ')' : 'prices, add all or only cheaper'),
        onclick: () => ui.optMode !== 'list' ? enqueue(it) : showPics(it, 'opts') });
      return el('td', { class: 'n' }, [b]);
    }

    // Redraws header state and table rows.
    function render() {
      runBtn.textContent = running ? '⏸ Pause' : '▶ Start';
      runBtn.className = 'aup-run ' + (running ? 'running' : 'paused');
      const all = Object.values(data.items);
      const miss = new Set(all.filter(it => !data.pinned[it.asin] && (!matchesText(it) || !inRanges(it, ui.ranges))).map(it => it.asin));
      const rows = all.filter(it => (!ui.onlyPriced || it.perOz != null || data.pinned[it.asin]) && !(ui.hideNonMatch && miss.has(it.asin)));
      const matching = rows.filter(it => !miss.has(it.asin)).length;
      const pinN = all.filter(it => data.pinned[it.asin]).length;
      const qn = queue.length + (qBusy ? 1 : 0);
      status.textContent = (running ? 'Collecting' : 'Paused') + ' · ' + matching + ' / ' + all.length + (pinN ? ' · ' + pinN + ' pinned' : '') + (qn ? ' · options: ' + qn + ' to go' : '');
      document.title = 'Unit price — ' + (running ? 'collecting' : 'paused') + ' (' + all.length + ')';
      const k = ui.sortKey, dir = ui.sortDir;
      const val = (it, key) => key === 'pin' ? (data.pinned[it.asin] ? 0 : 1) : key === 'opts' ? (it.of ? null : (otherOpts(it.asin) || { length: null }).length) : it[key];
      rows.sort((a, b) => {
        const va = val(a, k), vb = val(b, k);
        if (k === 'pin' && va === vb) return (a.perOz ?? 1e9) - (b.perOz ?? 1e9);
        const ea = va == null || va === '', eb = vb == null || vb === '';
        if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
        return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
      });
      for (const [key, label] of COLS)
        if (label) headCells[key].textContent = label + (key === k ? (dir > 0 ? ' ▲' : ' ▼') : '');
      const frag = document.createDocumentFragment();
      for (const it of rows) {
        const per = el('td', { class: 'n' + (it.warn ? ' aup-warn' : '') });
        if (it.perOz != null) {
          per.textContent = money(it.perOz, 3) + (it.kind === 'vol' ? ' fl' : '') + (it.warn ? ' ⚠' : '');
          per.title = (it.src === 'amazon' ? "Amazon's unit price" : 'From price ÷ size in title') + (it.warn ? '\n⚠ ' + it.warn : '');
        }
        frag.appendChild(rowOf[it.asin] = el('tr', { class: miss.has(it.asin) ? 'aup-miss' : data.pinned[it.asin] ? 'aup-pinned' : '' }, [
          el('td', {}, [el('button', { class: 'aup-x', text: '✕', title: 'Remove', onclick: () => removeItem(it.asin) })]),
          el('td', {}, [el('button', { class: 'aup-pin' + (data.pinned[it.asin] ? ' on' : ''), text: '📌',
            title: data.pinned[it.asin] ? 'Unpin' : 'Pin: stays after Clear and is never hidden by filters', onclick: () => togglePin(it.asin) })]),
          el('td', {}, [el('button', { class: 'aup-pic', text: '🖼', title: 'Show pictures; jump to it in the Amazon tab (page number blinks if it is on another page)', onclick: () => { showPics(it); jumpTo(it.of || it.asin, it.asin); } })]),
          el('td', {}, [el('a', { href: 'https://www.amazon.com/dp/' + it.asin, target: '_blank', rel: 'noopener', text: it.title, title: it.title })]),
          el('td', { class: 'n', text: money(it.price, 2) }),
          el('td', { class: 'n', text: it.size }),
          per,
          el('td', { class: 'n aup-dim', text: it.amzUnit }),
          optCell(it),
          el('td', it.of
            ? { class: 'n aup-dim aup-pg', text: (it.page || '') + '⤷', title: 'Option of: ' + it.ofTitle + (it.page ? ' (page ' + it.page + ')' : '') }
            : { class: 'n aup-dim aup-pg', text: String(it.page || '') }),
        ]));
      }
      tbody.replaceChildren(frag);
      showRangeState();
      applyHot();
      markShown();
      applyBlink();
    }

    GM_addValueChangeListener(kIn(id), (k, o, v, remote) => { if (remote && v) merge(v.items); });
    GM_addValueChangeListener(kHover(id), (k, o, v, remote) => { if (remote) { hot = v || ''; applyHot(); } });
    addEventListener('pagehide', () => {
      Object.assign(ui, { w: innerWidth, h: innerHeight, x: screenX, y: screenY });
      remember(ui.filter);
      ui.filter = '';
      saveUi();
      running = false;
      setState(false);
    });
    setState(true);
    render();
  }

  // ---- boot
  if (location.hash.startsWith(HASH)) runWindow(location.hash.slice(HASH.length));
  else runTab();
})();
