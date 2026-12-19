# Amazon-Unit-Price

Userscript (LibreWolf + Violentmonkey) on amazon.com. User's goal: find the cheapest product per ounce across ~10
search-result pages. Dormant until the menu item "Show pricing window" opens a popup window (a real window, so it
can sit outside the browser and resize natively). The window starts **paused**; Start/Pause controls collecting.
Table: ✕, 🖼, title, price, size, $/oz, Amazon's unit text, results page. Title filter (words required, `-word` excluded),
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
- Product options (not built; user asked 2026-12-19, `tests/Gummi Bears*.htm`): every /dp/ page holds the whole
  option list — `"dimensionValuesDisplayData" : {"<ASIN>":["<flavor>","<size>"],…}` (17 there), `variationValues`,
  `dimensionToAsinMap`. Other options' prices are NOT in the page (`"slotsFetched":false`); the page's own price is
  `twister-plus-price-data-price" value="36.67"` / `"desktop_buybox_group_1":[{"displayPrice":…,"priceAmount":…`.
  So a price per option = one /dp/ fetch per option. Option size text ("80 Ounce (Pack of 4)") parses with `parseSize`.
  Proven live (user ran a console loop, 2026-12-19): `fetch('/dp/'+asin+'?psc=1')` + those two regexes priced 14 of
  17; the 3 nulls are unexplained (B0G2WSSHKG is the page's `deletedLandingAsinInfo`, likely unavailable).
  Cheaper route (user's HAR, 2026-12-19): clicking an option calls `GET /gp/product/ajax/twisterDimensionSlotsDefault`
  `?isDimensionSlotsAjax=1&vs=1&asinList=<ASIN>&asin=…&productTypeDefinition=<ptd>&productGroupId=<pgid>&parentAsin=…`
  `&deviceType=web&showFancyPrice=false&twisterFlavor=twisterPlusDesktopConfigurator` (+ `X-Requested-With:
  XMLHttpRequest`) → ~1.2 KB JSON `{"ASIN":…,"Value":{"content":{"twisterSlotJson":{"isAvailable":true,"price":36.67}}}}`.
  `ptd`/`pgid`/`parentAsin` are in the page. `asinList` batches (user's console, 2026-12-19): 2 and 5 per call → all
  priced; 17 in one call → none, so chunk by 5. Parse per `"ASIN"` segment (split on `(?="ASIN"\s*:)`) — a lazy
  regex across segments can hand a slot-less ASIN the next one's price. No price ⇔ `isAvailable:false` (the 3
  blanks); `isAvailable` can be absent on a priced, buyable option. Blocker extensions don't matter (same-origin).
  The full switch is `/gp/twister/ajaxv2` (367 KB, `&&&`-separated chunks) — not needed.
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
