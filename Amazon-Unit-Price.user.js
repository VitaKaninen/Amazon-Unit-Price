// ==UserScript==
// @name        Amazon Unit Price
// @namespace   https://github.com/VitaKaninen
// @version     0.1.0
// @author      VitaKaninen
// @description Collects Amazon search results as you browse into a floating table with price per ounce; filter, sort, remove.
// @match       https://www.amazon.com/*
// @run-at      document-idle
// @inject-into content
// @grant       GM_setValue
// @grant       GM_getValue
// @grant       GM_addValueChangeListener
// @grant       GM_addStyle
// @grant       GM_info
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
  const UNIT_ALT = UNITS.map(u => '(' + u[0] + ')').join('|');
  const SIZE_RE = new RegExp('(\\d+(?:\\.\\d+)?|\\.\\d+)\\s*-?\\s*(?:' + UNIT_ALT + ')(?![a-z])', 'gi');
  const UNIT_ONLY_RE = new RegExp('^\\s*(\\d+(?:\\.\\d+)?)?\\s*(?:' + UNIT_ALT + ')\\s*$', 'i');
  const UNITPRICE_RE = /\(\s*\$\s*([\d,]+(?:\.\d+)?)(?:\s*\$\s*[\d,]+(?:\.\d+)?)?\s*\/\s*([^)]{1,25})\)/;
  const DISAGREE = 0.2;

  // Normalises thousands separators and decimal commas in a title.
  function normNums(s) {
    return s.replace(/(\d),(\d{3})(?!\d)/g, '$1$2').replace(/(\d),(\d)/g, '$1.$2');
  }

  // Which UNITS row a regex match hit (groups 2.. of SIZE_RE / UNIT_ONLY_RE).
  function unitOf(m, first) {
    for (let i = 0; i < UNITS.length; i++) if (m[first + i] !== undefined) return UNITS[i];
    return null;
  }

  // Pack count from a title: "6 x 12 oz", "Pack of 6", "6-Pack", "Case of 12".
  function packCount(t, m) {
    const before = t.slice(0, m.index);
    const after = t.slice(m.index + m[0].length);
    let r = before.match(/(\d+)\s*(?:x|×|\*)\s*$/i) || after.match(/^\s*(?:x|×|\*)\s*(\d+)(?![\d.]|\s*(?:fl|oz|ml|g|l\b))/i);
    if (r) return +r[1];
    if (/^\s*\(?\s*total/i.test(after)) return 1;
    r = t.match(/\b(?:pack|case|set|box)\s+of\s+(\d+)/i) || t.match(/\b(\d+)\s*-?\s*(?:pack|pk|packs)\b/i);
    return r ? +r[1] : 1;
  }

  // Total size of a listing from its title: {oz, kind, text} or null.
  function parseSize(title) {
    const t = normNums(title || '');
    SIZE_RE.lastIndex = 0;
    let m;
    while ((m = SIZE_RE.exec(t))) {
      const u = unitOf(m, 2);
      if (!u || !u[1]) continue;
      const each = parseFloat(m[1]) * u[2];
      if (!(each > 0)) continue;
      const n = packCount(t, m);
      return { oz: each * n, kind: u[1], text: (n > 1 ? n + ' × ' : '') + m[0].trim() };
    }
    return null;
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
    return { perOz: price / qty, kind: u[1], raw };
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
      if (calc != null && size.kind === amz.kind && Math.abs(calc - perOz) / perOz > DISAGREE)
        warn = 'From title: $' + calc.toFixed(3) + '/oz';
    } else if (calc != null) {
      perOz = calc; kind = size.kind; src = 'title';
    }
    return {
      asin, title, price, page,
      size: size ? size.text : '', sizeOz: size ? size.oz : null,
      amzUnit: amz ? amz.raw : '', perOz, kind, src, warn,
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { parseSize, parseUnitPrice, parsePrice, buildItem };
    return;
  }

  // ---- storage
  const K_ITEMS = 'aup_items', K_REMOVED = 'aup_removed', K_UI = 'aup_ui';
  const UI_DEFAULT = { sortKey: 'perOz', sortDir: 1, collapsed: false, filter: '', onlyPriced: false, x: null, y: null };
  let items = GM_getValue(K_ITEMS, {});
  let removed = GM_getValue(K_REMOVED, {});
  let ui = Object.assign({}, UI_DEFAULT, GM_getValue(K_UI, {}));
  const saveUi = () => GM_setValue(K_UI, ui);

  // ---- page reading
  // Innermost element per ASIN that holds a heading (Amazon nests data-asin wrappers).
  function findCards() {
    const out = [];
    document.querySelectorAll('[data-asin]').forEach(el => {
      const asin = el.getAttribute('data-asin');
      if (!/^[A-Z0-9]{10}$/.test(asin)) return;
      if (el.querySelector('[data-asin="' + asin + '"]')) return;
      if (!el.querySelector('h2')) return;
      out.push([asin, el]);
    });
    return out;
  }

  // Longest heading text in a card, else the image alt.
  function cardTitle(el) {
    let best = '';
    el.querySelectorAll('h2').forEach(h => {
      const s = (h.getAttribute('aria-label') || h.textContent || '').replace(/\s+/g, ' ').trim();
      if (s.length > best.length) best = s;
    });
    if (!best) { const img = el.querySelector('img[alt]'); if (img) best = img.alt.trim(); }
    return best.replace(/^Sponsored Ad\s*[-–]\s*/i, '');
  }

  // Main price of a card, skipping struck-through and unit prices.
  function cardPrice(el) {
    for (const p of el.querySelectorAll('.a-price')) {
      if (p.closest('.a-text-price') || p.getAttribute('data-a-strike') === 'true') continue;
      const off = p.querySelector('.a-offscreen');
      const s = off ? off.textContent : p.textContent;
      if (parsePrice(s) != null) return s;
    }
    return '';
  }

  // Reads every result on the page into storage.
  function scan() {
    const cards = findCards();
    if (!cards.length) return;
    const page = +(new URLSearchParams(location.search).get('page') || 1);
    let changed = false;
    for (const [asin, el] of cards) {
      if (removed[asin]) continue;
      const title = cardTitle(el);
      if (!title) continue;
      const rec = buildItem(asin, title, cardPrice(el), el.textContent.replace(/\s+/g, ' '), page);
      const old = items[asin];
      rec.seen = old ? old.seen : Date.now();
      if (!old || JSON.stringify(old) !== JSON.stringify(rec)) { items[asin] = rec; changed = true; }
    }
    if (changed) GM_setValue(K_ITEMS, items);
    ensurePanel();
    if (changed) render();
  }

  // ---- panel
  let panel, tbody, countEl, filterIn, onlyChk, headCells = {};
  const COLS = [
    ['x', ''], ['title', 'Item'], ['price', 'Price'], ['sizeOz', 'Size'],
    ['perOz', '$/oz'], ['amzUnit', 'Amazon unit'], ['page', 'Pg'],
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

  // Builds the floating panel once.
  function ensurePanel() {
    if (panel) return;
    GM_addStyle(`
      #aup-panel{position:fixed;z-index:2147483000;right:16px;bottom:16px;width:640px;max-width:95vw;
        background:#1e1e2e;color:#cdd6f4;font:12px/1.35 system-ui,sans-serif;border:1px solid #45475a;
        border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.45);display:flex;flex-direction:column;
        resize:both;overflow:hidden;height:420px;min-width:320px;min-height:36px}
      #aup-panel.aup-collapsed{height:auto!important;resize:none}
      #aup-panel.aup-collapsed .aup-body{display:none}
      #aup-panel .aup-head{display:flex;align-items:center;gap:8px;padding:6px 8px;background:#313244;cursor:move;user-select:none}
      #aup-panel .aup-head b{flex:1}
      #aup-panel button{background:#45475a;color:#cdd6f4;border:0;border-radius:4px;padding:2px 8px;cursor:pointer;font:inherit}
      #aup-panel button:hover{background:#585b70}
      #aup-panel .aup-body{display:flex;flex-direction:column;flex:1;min-height:0}
      #aup-panel .aup-tools{display:flex;gap:8px;align-items:center;padding:6px 8px}
      #aup-panel .aup-tools input[type=text]{flex:1;background:#313244;color:#cdd6f4;border:1px solid #45475a;border-radius:4px;padding:3px 6px;font:inherit}
      #aup-panel input[type=checkbox]{accent-color:#89b4fa}
      #aup-panel .aup-scroll{flex:1;overflow:auto;min-height:0}
      #aup-panel table{border-collapse:collapse;width:100%}
      #aup-panel th{position:sticky;top:0;background:#313244;text-align:left;padding:4px 6px;cursor:pointer;white-space:nowrap}
      #aup-panel td{padding:3px 6px;border-top:1px solid #313244;vertical-align:top}
      #aup-panel td.n{text-align:right;white-space:nowrap}
      #aup-panel td a{color:#cdd6f4;text-decoration:none}
      #aup-panel td a:hover{color:#89b4fa;text-decoration:underline}
      #aup-panel .aup-x{background:none;color:#f38ba8;padding:0 4px}
      #aup-panel .aup-warn{color:#f9e2af}
      #aup-panel .aup-dim{color:#6c7086}
      #aup-panel .aup-ver{color:#6c7086;font-size:11px;text-align:right;padding:2px 8px}
    `);
    countEl = el('span', { class: 'aup-dim' });
    const head = el('div', { class: 'aup-head' }, [
      el('b', { text: 'Unit price' }), countEl,
      el('button', { text: 'Clear', title: 'Forget all collected and removed listings', onclick: clearAll }),
      el('button', { text: '–', title: 'Collapse / expand', onclick: toggleCollapse }),
    ]);
    filterIn = el('input', { type: 'text', placeholder: 'Filter title: words to require, -word to exclude' });
    filterIn.value = ui.filter;
    filterIn.addEventListener('input', () => { ui.filter = filterIn.value; saveUi(); render(); });
    onlyChk = el('input', { type: 'checkbox' });
    onlyChk.checked = ui.onlyPriced;
    onlyChk.addEventListener('change', () => { ui.onlyPriced = onlyChk.checked; saveUi(); render(); });
    const tr = el('tr');
    for (const [key, label] of COLS) {
      const th = el('th', { text: label });
      if (key !== 'x') th.addEventListener('click', () => {
        ui.sortDir = ui.sortKey === key ? -ui.sortDir : 1; ui.sortKey = key; saveUi(); render();
      });
      headCells[key] = th; tr.appendChild(th);
    }
    tbody = el('tbody');
    panel = el('div', { id: 'aup-panel' }, [
      head,
      el('div', { class: 'aup-body' }, [
        el('div', { class: 'aup-tools' }, [filterIn, el('label', {}, [onlyChk, document.createTextNode(' only with $/oz')])]),
        el('div', { class: 'aup-scroll' }, [el('table', {}, [el('thead', {}, [tr]), tbody])]),
        el('div', { class: 'aup-ver', text: 'v' + GM_info.script.version }),
      ]),
    ]);
    if (ui.collapsed) panel.classList.add('aup-collapsed');
    if (ui.x != null) placeAt(ui.x, ui.y);
    makeDraggable(head);
    document.body.appendChild(panel);
  }

  // Moves the panel to a top-left position, kept on screen.
  function placeAt(x, y) {
    x = Math.max(0, Math.min(x, innerWidth - 80));
    y = Math.max(0, Math.min(y, innerHeight - 30));
    Object.assign(panel.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
  }

  // Drag the panel by its header; remembers the spot.
  function makeDraggable(handle) {
    handle.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const r = panel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = ev => placeAt(ev.clientX - dx, ev.clientY - dy);
      const up = () => {
        removeEventListener('mousemove', move); removeEventListener('mouseup', up);
        const p = panel.getBoundingClientRect(); ui.x = p.left; ui.y = p.top; saveUi();
      };
      addEventListener('mousemove', move); addEventListener('mouseup', up);
      e.preventDefault();
    });
  }

  function toggleCollapse() {
    ui.collapsed = !ui.collapsed; saveUi();
    panel.classList.toggle('aup-collapsed', ui.collapsed);
  }

  function clearAll() {
    if (!confirm('Forget all collected listings (and the ones you removed)?')) return;
    items = {}; removed = {};
    GM_setValue(K_ITEMS, items); GM_setValue(K_REMOVED, removed);
    scan(); render();
  }

  function removeItem(asin) {
    removed[asin] = 1; delete items[asin];
    GM_setValue(K_REMOVED, removed); GM_setValue(K_ITEMS, items);
    render();
  }

  // Title filter: all plain words required, -words excluded.
  function matchesFilter(it) {
    const t = it.title.toLowerCase();
    for (const w of ui.filter.toLowerCase().split(/\s+/).filter(Boolean)) {
      if (w[0] === '-' && w.length > 1) { if (t.includes(w.slice(1))) return false; }
      else if (!t.includes(w)) return false;
    }
    return !ui.onlyPriced || it.perOz != null;
  }

  const money = (v, d) => v == null ? '' : '$' + v.toFixed(d);

  // Redraws the table rows from storage.
  function render() {
    if (!panel) return;
    const all = Object.values(items);
    const rows = all.filter(matchesFilter);
    const k = ui.sortKey, dir = ui.sortDir;
    rows.sort((a, b) => {
      const va = a[k], vb = b[k];
      const ea = va == null || va === '', eb = vb == null || vb === '';
      if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
      return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
    });
    for (const [key, label] of COLS)
      if (key !== 'x') headCells[key].textContent = label + (key === k ? (dir > 0 ? ' ▲' : ' ▼') : '');
    countEl.textContent = rows.length + ' / ' + all.length;
    const frag = document.createDocumentFragment();
    for (const it of rows) {
      const per = el('td', { class: 'n' + (it.warn ? ' aup-warn' : '') });
      if (it.perOz != null) {
        per.textContent = money(it.perOz, 3) + (it.kind === 'vol' ? ' fl' : '');
        per.title = (it.src === 'amazon' ? "Amazon's unit price" : 'From price ÷ size in title') + (it.warn ? '\n⚠ ' + it.warn : '');
        if (it.warn) per.textContent += ' ⚠';
      }
      frag.appendChild(el('tr', {}, [
        el('td', {}, [el('button', { class: 'aup-x', text: '✕', title: 'Remove', onclick: () => removeItem(it.asin) })]),
        el('td', {}, [el('a', { href: 'https://www.amazon.com/dp/' + it.asin, target: '_blank', rel: 'noopener', text: it.title, title: it.title })]),
        el('td', { class: 'n', text: money(it.price, 2) }),
        el('td', { class: 'n', text: it.size }),
        per,
        el('td', { class: 'n aup-dim', text: it.amzUnit }),
        el('td', { class: 'n aup-dim', text: String(it.page || '') }),
      ]));
    }
    tbody.replaceChildren(frag);
  }

  // ---- boot
  GM_addValueChangeListener(K_ITEMS, (n, o, v, remote) => { if (remote) { items = v || {}; render(); } });
  GM_addValueChangeListener(K_REMOVED, (n, o, v, remote) => { if (remote) removed = v || {}; });
  let timer = 0;
  new MutationObserver(recs => {
    if (panel && recs.every(r => panel.contains(r.target))) return;
    clearTimeout(timer); timer = setTimeout(scan, 600);
  })
    .observe(document.body, { childList: true, subtree: true });
  scan();
  if (panel) render();
})();
