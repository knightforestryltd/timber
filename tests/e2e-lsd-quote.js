'use strict';
// v15.14 LSD search on the Quote page (Google faked by e2e-lib: reverse geocode answers "Testville" at 53.45, -113.45).
//   node tests/e2e-lsd-quote.js <site folder>     (BACKEND=<company-apps-script.gs> when it is not inside the folder)
const path = require('path');
const { serve, setup } = require('./e2e-lib');
const { seedCompany } = require('./seed');
const { agroup, check, eq, summary } = require('./harness');
const signIn = require('./steps/office-signin');
const SITE = path.resolve(process.argv[2]), BASE = 'http://127.0.0.1:8152/';
(async () => {
  const srv = await serve(SITE, 8152);
  const seed = seedCompany(process.env.BACKEND || path.join(SITE, 'company-apps-script.gs'));
  const E = await setup({ rt: seed.rt });
  const c = await E.newContext(), p = await c.newPage(); E.watch(p, 'office');
  const bookings = [], googleAsked = [];
  p.on('request', r => { const u = r.url();
    if (r.method() === 'POST' && /script\.google/.test(u)) { try { const j = JSON.parse(r.postData() || '{}'); if (j.options) bookings.push(j); } catch (e) {} }
    if (/googleapis\.com/.test(u)) googleAsked.push(decodeURIComponent(u)); });
  await signIn(p, BASE);
  await p.goto(BASE + 'index.html'); await p.waitForTimeout(1500);
  await p.evaluate(() => { const orig = google.maps.Geocoder.prototype.geocode; window.__geoAsked = []; google.maps.Geocoder.prototype.geocode = function (q, cb) { window.__geoAsked.push(q.address || ('reverse ' + JSON.stringify(q.location))); return orig.call(this, q, cb); }; });
  const msg = () => p.textContent('#lsdMsg');
  const book = async (name) => { await p.fill('#customerName', name); await p.click('#btnBookLoad'); await p.waitForSelector('#notesModal.show'); await p.waitForTimeout(300); await p.click('#btnNotesOk'); await p.waitForTimeout(1500); return bookings[bookings.length - 1]; };

  await agroup('L1. LSD bar just above the delivery address', async () => {
    const order = await p.evaluate(() => { const a = document.getElementById('lsdInput'), b = document.getElementById('addressInput'); return !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)); });
    check(order, 'LSD bar comes before the delivery address bar');
    check(/coordinates/.test(await p.getAttribute('#addressInput', 'placeholder')), 'address bar says it takes coordinates');
  });

  await agroup('L2. Find an Alberta LSD: pin, satellite, coordinates in the address bar, where it is', async () => {
    await p.fill('#lsdInput', '10-23-45-7 W5'); await p.click('#btnLsdFind'); await p.waitForFunction(() => /Found/.test(document.getElementById('lsdMsg').textContent)); await p.waitForTimeout(500);
    const t = await msg();
    check(/Found 10-23-045-07W5 \(LSD\)/.test(t), 'found and written the standard way ("' + t.slice(0, 60) + '")');
    eq(await p.inputValue('#addressInput'), '52.89665, -114.90480', 'coordinates put in the delivery address bar');
    check(/52\.89665, -114\.90480/.test(t) && !!(await p.$('#btnLsdCopy')), 'coordinates shown with a Copy button');
    eq(await p.textContent('#btnMapType'), 'Map', 'satellite view switched on (button now offers "Map")');
    check(/km [NSEW]{1,2} of Testville/.test(t), 'where it is, from Google: "' + (t.match(/\d+ km [NSEW]+ of Testville/) || [''])[0] + '"');
    check(/Alberta official survey/.test(t) && /Open Government Licence/.test(t), 'method, accuracy and the licence credit shown');
    check(await p.evaluate(() => !!(lsdMarker && lsdMarker.l && lsdMarker.l.dragend)), 'pin can be dragged');
    check(!(await p.evaluate(() => window.__geoAsked.some(a => /W5/.test(a)))), 'Google was never asked to find the LSD text');
  });

  await agroup('L3. Calculate, View Quote and Book use the LSD', async () => {
    await p.fill('#customerPhone', '780-555-0103'); await p.check('.species-cb[value="Birch"]'); await p.click('#btnCalculate'); await p.waitForSelector('.price-chip', { timeout: 15000 });
    check(!!(await p.$('.price-chip')), 'prices calculated from the LSD position');
    await p.click('.price-chip'); await p.fill('#customerName', 'Lsd Client'); await p.click('#btnViewQuote'); await p.waitForTimeout(500);
    const vq = await p.evaluate(() => document.getElementById('dispatchBody').innerText);
    check(/10-23-045-07W5 \(\d+ km [NSEW]+ of Testville\)/.test(vq), 'View Quote summary: customer address = LSD (where it is): "' + (vq.match(/10-23-045-07W5 \([^)]*\)/) || [''])[0] + '"');
    await p.click('#btnCloseCost');
    const b = await book('Lsd Client');
    check(/^10-23-045-07W5 \(\d+ km [NSEW]+ of Testville\)$/.test(b.address), 'booked address: "' + b.address + '"');
    eq([b.addrLat, b.addrLon], [52.89665, -114.9048], 'the pin position goes with the booking (for Dispatch and drivers)');
    const row = seed.rt.get({ svc: 'loads', k: seed.key }).rows.find(x => x.customerName === 'Lsd Client') || {};
    eq(row.address, b.address, 'Dispatch / sheet row has the LSD address');
  });

  await agroup('L4. Drag the pin to the gate', async () => {
    await p.evaluate(() => lsdMarker.l.dragend({ latLng: new google.maps.LatLng(52.897, -114.904) })); await p.waitForTimeout(500);
    eq(await p.inputValue('#addressInput'), '52.89700, -114.90400', 'address bar follows the pin');
    check(/pin moved/.test(await msg()), 'says the pin was moved');
    const b = await book('Lsd Gate');
    eq([b.addrLat, b.addrLon, /^10-23-045-07W5 \(/.test(b.address)], [52.897, -114.904, true], 'booked at the moved pin, still with the LSD as the address');
  });

  await agroup('L5. Other address input still works', async () => {
    await p.fill('#addressInput', '52.50000, -113.50000'); await p.click('#btnCalculate'); await p.waitForSelector('.price-chip', { timeout: 15000 }); await p.click('.price-chip');
    const b = await book('Coords Typed');
    eq(b.address, '52.50000, -113.50000', 'coordinates typed in the address bar: booked as typed (the LSD is not used)');
    await p.fill('#lsdInput', ''); await p.fill('#addressInput', '16-36-048-28 W3'); await p.click('#btnCalculate'); await p.waitForTimeout(3000);
    check(/Found 16-36-048-28W3 \(LSD\)/.test(await msg()) && /federal township grid \(Saskatchewan\)/.test(await msg()), 'an LSD typed in the address bar is converted (Saskatchewan LSD, township grid)');
    check(/^5\d\.\d{5}, -1\d\d\.\d{5}$/.test(await p.inputValue('#addressInput')), 'address bar now holds its coordinates (' + await p.inputValue('#addressInput') + ')');
    check(!(await p.evaluate(() => window.__geoAsked.some(a => /W3/.test(a)))), 'Google was never asked to find it');
  });

  await agroup('L6. A wrong LSD is refused clearly', async () => {
    const before = await p.inputValue('#addressInput');
    await p.fill('#lsdInput', '10-23-045-34W5'); await p.click('#btnLsdFind'); await p.waitForTimeout(800);
    check(/not in the survey grid/.test(await msg()), 'township that does not exist: "' + (await msg()).slice(0, 80) + '"');
    await p.fill('#lsdInput', '12 Main St'); await p.click('#btnLsdFind'); await p.waitForTimeout(300);
    check(/Not a legal land description/.test(await msg()), 'a street address in the LSD bar: says what to type');
    eq(await p.inputValue('#addressInput'), before, 'the delivery address is left as it was');
  });

  const out = summary('LSD SEARCH ON QUOTE (v15.14)');
  console.log(out.text);
  console.log('\npage errors:', JSON.stringify(E.log.pageErrors, null, 1));
  console.log('console errors:', JSON.stringify(E.log.consoleErrors.slice(0, 10), null, 1));
  await E.browser.close(); srv.close();
  process.exit(out.fail || out.err ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
