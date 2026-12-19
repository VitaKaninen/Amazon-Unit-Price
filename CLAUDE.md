# Amazon-Unit-Price

Userscript (LibreWolf + Violentmonkey): on amazon.com, every search result seen is stored (keyed by ASIN) and shown
in a floating table: title, price, size, $/oz, Amazon's own unit text, results page. User's goal: find the cheapest
product per ounce across ~10 result pages. Title filter (words required, `-word` excluded), sortable columns, ✕ removes
a listing for good (until Clear).

Tests: `node tests/parse.test.js` → `DONE 0 failed` (parsing). Panel: serve this folder (`.claude/launch.json`
"aup-tests", copy it into the session's cwd `.claude/` if the session starts elsewhere), open `/tests/mock.html`.
The mock's markup is an assumed shape of Amazon results, not verified against the live site.

## Rules that prevent regressions
- Recognition is attribute/text based (`data-asin`, `.a-price .a-offscreen`, "($x/Unit)" text), not learned.
  Departs from the folder's learn-the-structure rule; v0.1.0 shipped that way pending the user's call.
- $/oz prefers Amazon's unit price when its unit converts to oz/fl oz; else price ÷ title size. Both present and
  >20 % apart → ⚠ on the cell (Amazon's unit prices are sometimes wrong, title sizes often ambiguous).
- Weight oz and fluid oz are kept apart (`kind`), shown as "fl"; they still sort together.
- `mg` is skipped as a size (it is a dose, not package weight). "Count"/"ct" is never a pack multiplier (ambiguous).
- The script exports its parse functions when `module` exists and returns before touching the DOM — keep that
  guard above the storage section or the node test breaks.
- MutationObserver ignores mutations inside the panel, or every render triggers a rescan.
- Live amazon.com was never available to Claude (Claude in Chrome blocks the site) — selectors are untested there.
