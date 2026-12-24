# Amazon-Unit-Price

Userscript (LibreWolf + Violentmonkey) on amazon.com. User's goal: find the cheapest product per ounce across ~10
search-result pages. Dormant until the menu item "Show pricing window" opens a popup window (a real window, so it
can sit outside the browser and resize natively). The window starts **paused**; Start/Pause controls collecting.
Table: ✕, 📌, 🖼, title, price, size, $/oz, Amazon's unit text, Opt (other options), results page. Title filter (words required, `-word` excluded),
sortable columns, ✕ removes a listing for good (until Clear). Closing the window stops collecting; data is kept
for that tab.

Tests: `node tests/parse.test.js` → `DONE 0 failed` (parsing). Window + tab: serve this folder (`.claude/launch.json`
"aup-tests"), open `/tests/mock.html` (the tab; its "menu" button calls the menu command) and, in a second tab,
`/tests/mock.html#aup-window=<sessionStorage.aup_id of the first>` (the window). `AUP_TEST_DP_URL` points the
picture fetch at `tests/dp/` (folders with `index.html`, so the server sends HTML for the frame; only B0AAAAAAA1 has a gallery; the rest 404 → fallback path). The built-in browser blocks popups
from Claude's clicks, so the real `window.open` path is only testable by the user. The mock loads the script with a
`?timestamp` because the pane caches it (a stale copy once made a test run the old version).
Real page: `tests/amazon-sample.html` (user's saved "peanut butter" results, 2026-12-18; gitignored — it can hold
the user's name/address; so is every `tests/Amazon*` and `*_files/` — check `git check-ignore` on any new saved
page before committing). Serve the folder, open it, then in the page: fetch the script text, run it with a
`module` shim, call `module.exports.readPage()`. Expected: 75 records, 72 unique ASINs, 2 pack warnings.

## Design
- Tab id = `sessionStorage.aup_id` (survives navigation, dies with the tab; a duplicated tab shares it).
- GM keys per tab id: `aup_s_<id>` state `{open, running, ts}` (written only by the window), `aup_in_<id>` the
  current page's records (written only by the tab, only while open && running), `aup_h_<id>` hovered ASIN (tab), `aup_d_<id>` `{items, removed}`
  (written only by the window, which merges `aup_in` changes), `aup_go_<id>` `{asin, ts}` jump request (window),
  `aup_got_<id>` `{asin, ts, found}` the tab's answer (tab). One writer per key — keep it that way.
- Window = `https://www.amazon.com/aup-pricing-window#aup-window=<id>`, an Amazon 404 page; the script runs there at
  document-start, `window.stop()`s it and replaces the document. Same origin, so the script itself runs in the
  window — an about:blank popup driven by the tab would die when the tab navigates.
- `openWindow` calls `window.open(URL, name)` directly, so an open window reloads (and comes back paused).
  Failed approach: `window.open('', name)` then `w.location.replace(URL)` — in LibreWolf the popup stayed about:blank
  (user, v0.3.0). Popup blocked (a menu click does not count as a user gesture in LibreWolf) → 15 s on-page
  "Open pricing window" button; after the user allowed popups for amazon.com that button opens it.
- Opens as a tab, not a window, on the user's LibreWolf: `browser.link.open_newwindow.restriction` = 0 there
  (forces every script popup into a tab; 2 = Firefox default). Settled (user, 2026-12-18): keep the tab, the user
  drags it out. With 2, a real window opened but stayed empty: the user's auto-container extension put it in a
  temporary container. Don't reopen this.
- Tab scans are **throttled** (`SCAN_MS`, on mutation and scroll), never debounced: Amazon mutates nonstop, so a
  debounce never fired after the first scan (v0.4.0: only the first ~10 results were collected).
- Hover: while the window is open (paused too) the tab writes the hovered card's ASIN to `aup_h_<id>`; the window
  highlights and scrolls to that row.
- Filter: "hide non-matches" on = drop them; off = keep them dimmed with a red edge (`aup-miss`). "only with $/oz"
  always hides. Closing the window clears the filter (user, v0.7.0) after saving it to `aup_ui.filterHistory`
  (most recent first, `HIST_MAX`); also saved on the input's `change` (Enter/blur). ▾ lists them; ✕ forgets one.
- Ranges (user, v0.14.0): "Size / price ▾" = double-ended sliders for weight, volume, price; one lb-gal / kg-L switch
  moves each limit to the nearest stop. `ui.ranges` holds values in oz / fl oz / $, not positions. A weight listing is
  checked only against Weight, a fluid one only against Volume. Unknown size or price passes ("only with $/oz" drops
  those). No size in the title → price ÷ Amazon's unit price. Out of range = a filter miss, so "hide non-matches"
  applies. Unlike the title filter they persist when the window closes; the button is blue while any is set.
- Pins (user, v0.15.0): `data.pinned[asin]`, kept outside the record because `merge` replaces records. Clear keeps pinned
  listings and their options; ✕ removes even a pinned one. Pins ignore every filter and sort in place, so new listings
  rank against them; clicking the 📌 header puts them on top, by $/oz. Clear must also drop cleared ASINs from
  `products`, or a listing collected again never refills `data.opts` and its `?` hangs on `…`.
- Window opens paused every time; `pagehide` writes `open:false` and saves size/position to `aup_ui`.
- 🖼 (user, v0.8.0): opens the picture pane and asks the tab to jump. Tab: card on this page → scroll + outline,
  answers found; else answers not found → the window blinks that row's Pg cell; no answer in `GO_WAIT_MS` → blink.
  The pane docks at the bottom, not as an overlay, so the table and the blink stay visible. Pictures: the card's
  largest srcset image first (`img` in each record), then `fetch(DP_URL + asin)` once per ASIN and `parseGallery`
  (hiRes else large). Real shape (user's saved page `tests/Amazon.com-item.htm`, 2026-12-19, 8 pictures):
  `'colorImages': { 'initial': A.$.parseJSON('[{"hiRes":…,"large":…},…]')}` — the parseJSON wrapper broke v0.8.0
  (one picture only). A later `colorImages":{"<variant name>":[…]}` copy exists; the first match is the right one.
  `tests/dp/B0AAAAAAA1` mocks this shape; a missing block falls back to the search picture with a note.
  "📄 Full listing" (v0.10.0) swaps the pane to the product page in an iframe, `sandbox` without top-navigation so
  any frame-busting script can't navigate the window away; the mode persists as `ui.paneMode`. `@noframes` keeps
  the script out of that frame. Unverified on live Amazon: whether it allows framing (same origin, so likely).
  The product-page fetch is one per click, user-initiated, so it is not wired to us-log.
- Options (user, v0.12.0): "Opt" column = `?` until the listing's product page is read (click, or 🖼 — `loadProduct`
  reads pictures and options from one fetch); then the count of *other* options, names in the tooltip. Click → pane
  "☰ Options": every option with price/size/$/oz/stock; "Add all" (priced, not in list, not removed) and "Add cheaper"
  = cheaper per oz **than the listing it came from** (user's choice, not the best in the table). Counts load only on
  click (user's choice: no background fetching of product pages). Added rows carry `of`/`ofTitle`; Pg shows the
  parent's page + `⤷`; 🖼 on them jumps to the parent card and blinks the option row. `data.opts[asin]` persists
  `{parent, ptd, pgid, list:[{asin,label}]}`.
  - Opt-click mode (user, v0.13.0; `ui.optMode`, select in the tools bar): `list` = the above; `cheaper`/`all` =
    clicking `?` or a count queues the listing (`enqueue` → `pump`, one listing at a time, `QUEUE_GAP_MS` apart,
    mode captured at click). Cell: ⏳ queued, … working, `N +k` done (k added; memory only, gone on reload), `!` failed
    (click retries). Status shows "options: n to go". The user's intent: click 5–10 listings, walk away.
  - Option list: `"dimensionValuesDisplayData" : {"<ASIN>":["<flavor>","<size>"],…}` in every /dp/ page (Gummi
    Bears: 17). Label without a size (flavor-only) → size from the parent title (`buildOption`).
  - Prices (user's HAR + console, 2026-12-19): `GET /gp/product/ajax/twisterDimensionSlotsDefault?isDimensionSlotsAjax=1
    &vs=1&asinList=A,B,…&asin=A&productTypeDefinition=<ptd>&productGroupId=<pgid>&parentAsin=…&deviceType=web
    &showFancyPrice=false&twisterFlavor=twisterPlusDesktopConfigurator` + `X-Requested-With: XMLHttpRequest` →
    `"twisterSlotJson":{"isAvailable":…,"price":…}` per ASIN. 5 per call priced all; 17 in one call → none
    (`SLOT_CHUNK`). Split on `"ASIN"` segments — a lazy regex across segments gives a slot-less ASIN the next price.
    No price ⇔ `isAvailable:false`; `isAvailable` can be absent on a buyable option. A /dp/ fetch per option also
    works (`twister-plus-price-data-price" value=`), ~1000× the bytes.
  - Mock: `AUP_TEST_SLOT_URL` → static `tests/slots/index.html` (answers every mock option whatever is asked).
  - Option fetches are click-triggered (1 page + 1 small request per 5 options) and not wired to us-log.
- Other tabs' keys are deleted when their state is >3 days old (checked on open); there is no tab-close event.

## Rules that prevent regressions
- Recognition is attribute/text based (`data-asin`, `.a-price .a-offscreen`, "($x/Unit)" text), not learned.
  Departs from the folder's learn-the-structure rule pending the user's call.
- Card = **outermost** `[data-asin]` holding an `h2` and no other ASIN. Amazon repeats the ASIN on inner boxes
  (add-to-cart, compare); the old innermost rule caught those, which have no title (v0.5.0: 10 of 60 found).
  "No other ASIN" keeps carousels/containers out.
- $/oz prefers Amazon's unit price when its unit converts to oz/fl oz; else price ÷ title size. Both present and
  >20 % apart → ⚠ on the cell. Exception: title has an N-pack and Amazon's figure ≈ price ÷ one unit (within
  `PACK_MISS`) → Amazon ignored the pack; use the title (seen on Kirkland 2-pack, WOWBUTTER 6-pack).
- Weight oz and fluid oz are kept apart (`kind`), shown as "fl"; they still sort together. Amazon writes "/ounce"
  for liquids too: a bare-ounce Amazon unit on a title sized in a volume unit is labelled fluid.
- `mg` is skipped as a size (a dose). Grams count only when the title has no other unit, and a size followed by
  protein/fiber/sugar/fat/carbs is skipped ("7g Protein" once beat "40 Oz").
- Pack count: "N x size", "N (size)", "Pack/Case/Set/Box of N", "N-pack", then "N Count"/"N ct" last (real data:
  "16-Ounce Jar, 6 Count" is 6 jars, matching Amazon's unit price). Count alone never creates a size.
- The parse functions are exported when `module` exists and the script returns before touching the DOM — keep
  that guard above the shared section or the node test breaks.
- Every `const` used by `runTab`/`runWindow` sits above the boot lines at the bottom (TDZ).
- `AUP_TEST_WINDOW_URL` is a test hook (page global set by the mock); invisible in Violentmonkey's sandbox.
- Live amazon.com is not reachable by Claude (Claude in Chrome blocks the site); the saved sample is the evidence.
