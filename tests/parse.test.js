// node tests/parse.test.js — asserts title/unit-price parsing; prints DONE n failed.
const { parseSize, parseUnitPrice, parsePrice, buildItem } = require('../Amazon-Unit-Price.user.js');

let failed = 0;
const near = (a, b) => a != null && Math.abs(a - b) < 1e-3 * Math.max(1, Math.abs(b));
function check(name, ok, got) { if (!ok) { failed++; console.log('FAIL', name, JSON.stringify(got)); } }

const sizes = [
  ['Folgers Classic Roast Ground Coffee, 25.9 Ounce Canister', 25.9, 'wt'],
  ['Spindrift Sparkling Water, 12 fl oz (Pack of 24)', 288, 'vol'],
  ['Kirkland Olive Oil, 2 L', 67.628, 'vol'],
  ['Arm & Hammer Laundry Detergent 1 Gallon', 128, 'vol'],
  ['Barilla Pasta, 16 oz. Box (Pack of 12)', 192, 'wt'],
  ['Quaker Oats 6 x 18 oz', 108, 'wt'],
  ['Rice 5 lb Bag', 80, 'wt'],
  ['Dove Body Wash 500ml', 16.907, 'vol'],
  ['Hershey Bar 1,5 kg', 52.911, 'wt'],
  ['Protein Powder 907g', 31.993, 'wt'],
  ['Mustard 12-Pack, 8 oz each', 96, 'wt'],
  ['Vitamin C 500 mg, 100 Tablets', null, null],
  ['Snack Mix 2 oz x 30', 60, 'wt'],
  ['Cereal Family Size 18.8 oz, Case of 10', 188, 'wt'],
  ['Spice Set 8 Count', null, null],
  ['Soda Variety 72 oz total, 6-Pack', 72, 'wt'],
  // real titles (peanut butter search, 2026-12-18)
  ['Jif Creamy Peanut Butter, 7g Protein (7% DV), 40 Oz. Jar', 40, 'wt'],
  ['Jif Extra Crunchy Peanut Butter, 7g Protein (7% DV), 10 (28 Oz.) Jars', 280, 'wt'],
  ['Jif Creamy Peanut Butter, 16-Ounce Jar, 6 Count', 96, 'wt'],
  ['Jif Creamy Peanut Butter, 4-Pound Can', 64, 'wt'],
  ['SKIPPY Creamy Peanut Butter, Plant Based Protein, 40oz x2', 80, 'wt'],
  ['Crazy Richard\'s NUT_BUTTER (16 Ounce (Pack of 1), Creamy)', 16, 'wt'],
  ['Protein Bar 20g Protein, 12 Bars', null, null],
  ['Imported Pasta 500g', 17.637, 'wt'],
];
for (const [t, oz, kind] of sizes) {
  const r = parseSize(t);
  if (oz == null) check('size null: ' + t, r == null, r);
  else check('size: ' + t, r && near(r.oz, oz) && r.kind === kind, r);
}

const ups = [
  ['blah ($0.31$0.31/Ounce) more', 0.31, 'wt'],
  ['($3.99/Fl Oz)', 3.99, 'vol'],
  ['($5.32/lb)', 5.32 / 16, 'wt'],
  ['($1.20/100 g)', 1.2 / 3.5274, 'wt'],
  ['($0.25/Count)', null, null],
  ['($12.50/Gallon)', 12.5 / 128, 'vol'],
];
for (const [t, per, kind] of ups) {
  const r = parseUnitPrice(t);
  if (per == null) check('unit no oz: ' + t, r && r.perOz == null, r);
  else check('unit: ' + t, r && near(r.perOz, per) && r.kind === kind, r);
}
check('no unit price', parseUnitPrice('$4.99 list price') == null, parseUnitPrice('$4.99 list price'));
check('price', parsePrice('$1,234.56') === 1234.56, parsePrice('$1,234.56'));

const a = buildItem('B000000001', 'Coffee 12 oz (Pack of 2)', '$10.00', '($0.42/Ounce)', 1);
check('prefers amazon', near(a.perOz, 0.42) && a.src === 'amazon' && !a.warn, a);
const b = buildItem('B000000002', 'Coffee 12 oz', '$12.00', 'no unit', 2);
check('falls back to title', near(b.perOz, 1) && b.src === 'title', b);
const c = buildItem('B000000003', 'Coffee 12 oz', '$12.00', '($0.50/Ounce)', 1);
check('flags disagreement', c.warn !== '', c);

const d = buildItem('B000000004', 'Olive Oil 16.9 fl oz', '$10.00', '($0.59/ounce)', 1);
check('amazon /ounce on a fl oz title is fluid', d.kind === 'vol' && near(d.perOz, 0.59), d);
const e = buildItem('B000000005', 'Peanut Butter 16 oz', '$2.00', '($0.13/ounce)', 1);
check('amazon /ounce on an oz title stays weight', e.kind === 'wt', e);

const f = buildItem('B000000006', 'Kirkland Signature Organic Peanut Butter, Creamy, 28 oz (2 Pack)', '$27.99', '($1.00/ounce)', 1);
check('amazon ignoring the pack -> title wins', near(f.perOz, 0.4998) && f.src === 'title' && f.warn, f);

// pictures
const { fullImg, parseGallery } = require('../Amazon-Unit-Price.user.js');
check('fullImg strips size modifier', fullImg('https://m.media-amazon.com/images/I/71WWwuvrvgL._AC_UL960_QL65_.jpg') === 'https://m.media-amazon.com/images/I/71WWwuvrvgL.jpg');
check('fullImg leaves plain URL', fullImg('https://m.media-amazon.com/images/I/71WWwuvrvgL.jpg') === 'https://m.media-amazon.com/images/I/71WWwuvrvgL.jpg');
const g = parseGallery(require('fs').readFileSync(__dirname + '/dp/B0AAAAAAA1/index.html', 'utf8'));
check('gallery: 3 pictures, hiRes preferred, null hiRes -> large, stops at array end',
  g.length === 3 && g[0].big === '/tests/img/1.svg' && g[1].big === '/tests/img/2.svg' && !JSON.stringify(g).includes('WRONG'), g);
check('gallery: none on a page without colorImages', parseGallery('<html>captcha</html>').length === 0);

// options (mock shapes follow the user's saved Gummi Bears pages and HAR, 2026-12-19)
const { parseOptions, parseSlots, buildOption } = require('../Amazon-Unit-Price.user.js');
const fs = require('fs');
const op = parseOptions(fs.readFileSync(__dirname + '/dp/B0AAAAAAA1/index.html', 'utf8'));
check('options: list, parent, ptd, pgid', op.list.length === 6 && op.parent === 'B0PARENT01' && op.ptd === 'COFFEE'
  && op.pgid === 'grocery_display_on_website' && op.list[1].label === 'Decaf / 25.9 Ounce', op);
check('options: none on a page without twister data', parseOptions('<html></html>').list.length === 0);
const sl = parseSlots(fs.readFileSync(__dirname + '/slots/index.html', 'utf8'));
check('slots: price, missing isAvailable = available, out of stock', sl.B0OPT00001.price === 9.99 && sl.B0OPT00004.avail === true
  && sl.B0OPT00003.avail === false && sl.B0OPT00003.price === null, sl);
check('slots: a slot-less segment does not borrow the next price',
  !parseSlots('"ASIN" : "B0NOSLOT01", "x":1 }\n"ASIN" : "B0HASSLOT1", "twisterSlotJson":{"price":5}').B0NOSLOT01);
const parent = { asin: 'B0AAAAAAA1', title: 'Folgers Classic Roast Ground Coffee, 25.9 Ounce Canister', page: 3 };
const ob = buildOption(op.list[4], sl.B0OPT00004, parent);
check('option record: size from label, page and parent kept', near(ob.perOz, 24 / 72) && ob.page === 3 && ob.of === 'B0AAAAAAA1', ob);
const flav = buildOption({ asin: 'B0FLAVOR01', label: 'Cherry' }, { price: 10, avail: true }, { asin: 'B0P', title: 'Gummies 2 lb bag', page: 1 });
check('option record: flavor-only label takes the listing size', near(flav.perOz, 10 / 32), flav);

// range filters
const { RANGES, rangePos, rangeVals, rangeText, inRanges } = require('../Amazon-Unit-Price.user.js');
const mk = (title, price, unit) => buildItem('B0RANGE001', title, price, unit || '', 1);
const R = { wt: [16, 160], vol: [16, 128], price: [null, 50] };
for (const [title, price, want, unit] of [
  ['Honey 55 Gallon Drum', '$40', false], ['Milk 1 Gallon', '$5', true], ['Water 500 ml', '$2', true],
  ['Rice 25 lb', '$20', false], ['Rice 10 lb', '$50', true], ['Rice 10 lb', '$50.01', false],
  ['Tea sample 0.5 oz', '$1', false], ['Flour 453 g', '$3', true], ['Oil 4 fl oz', '$3', false],
  ['Coffee Mug', '$9', true], ['Coffee Mug', '$90', false], ['Rice 5 lb', '', true], ['Rice 25 lb', '', false],
  ['Nut butter tub', '$40', false, '($0.10/Ounce)'], ['Oats 1 lb (Pack of 12)', '$20', false],
]) check('range: ' + title + ' ' + price, inRanges(mk(title, price, unit), R) === want, want);
check('no ranges: everything passes', inRanges(mk('Honey 55 Gallon Drum', '$4000'), {}));
for (const r of RANGES) for (const u of ['imp', 'met']) {
  const l = r[u];
  check('stops ascend ' + r.key + u, l.every((s, i) => !i || s.v > l[i - 1].v));
  for (let a = 0; a <= l.length; a++) for (let b = a + 1; b <= l.length + 1; b++) {
    const p = rangePos(l, rangeVals(l, [a, b]));
    check('positions round-trip ' + r.key + u, p[0] === a && p[1] === b, [a, b, p]);
  }
}
const W = RANGES[0];
check('range text', rangeText(W.imp, rangePos(W.imp, [16, 160])) === '1 lb – 10 lb' && rangeText(W.met, rangePos(W.met, [16, 160])) === '500 g – 5 kg'
  && rangeText(W.imp, rangePos(W.imp, [null, null])) === 'any', rangeText(W.met, rangePos(W.met, [16, 160])));

console.log('DONE', failed, 'failed');
process.exitCode = failed ? 1 : 0;
