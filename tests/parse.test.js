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

console.log('DONE', failed, 'failed');
process.exitCode = failed ? 1 : 0;
