'use strict';
// Quote v15.12: 3 route options, each in road pieces at its speed limit but never over the max truck speed (Settings).
// Price = the selected route. Cycle time (booked drive / total hours) = the slowest route.
//   node tests/e2e-quote-routes.js <site folder>     (BACKEND=<company-apps-script.gs> if it is not inside the folder)
const path = require('path');
const { serve, setup } = require('./e2e-lib');
const { seedCompany } = require('./seed');
const { agroup, check, eq, summary } = require('./harness');
const signIn = require('./steps/office-signin');
const SITE = path.resolve(process.argv[2]), BASE = 'http://127.0.0.1:8150/';
// seed: max speed 80 km/h, Tandem $120/h, 45 L/100 km, 20 t, 1 h loading; Birch $60/t at Home Yard; fuel $1.60; GST 5 %
const ROUTES = { routes: [
  { distanceMeters: 55000, duration: '2209s', description: 'Hwy 2', polyline: { encodedPolyline: '' }, legs: [{ steps: [{ distanceMeters: 40000, staticDuration: '1309s' }, { distanceMeters: 15000, staticDuration: '900s' }] }] },
  { distanceMeters: 50000, duration: '3000s', description: 'Range Rd', polyline: { encodedPolyline: '' }, legs: [{ steps: [{ distanceMeters: 10000, staticDuration: '600s' }, { distanceMeters: 40000, staticDuration: '2400s' }] }] },
  { distanceMeters: 64000, duration: '2095s', description: 'Hwy 12', polyline: { encodedPolyline: '' }, legs: [{ steps: [{ distanceMeters: 64000, staticDuration: '2095s' }] }] }] };

(async () => {
  const srv = await serve(SITE, 8150);
  const seed = seedCompany(process.env.BACKEND || path.join(SITE, 'company-apps-script.gs'));
  const E = await setup({ rt: seed.rt });
  const c = await E.newContext(), p = await c.newPage(); E.watch(p, 'office');
  let asked = null; const bookings = [];
  await c.route(/routes\.googleapis\.com\/directions\/v2:computeRoutes/, r => { asked = r.request().headers()['x-goog-fieldmask']; r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ROUTES) }); });
  p.on('request', r => { if (r.method() === 'POST' && /script\.google/.test(r.url())) { try { const j = JSON.parse(r.postData() || '{}'); if (j.options) bookings.push(j); } catch (e) {} } });
  await signIn(p, BASE);

  await agroup('Q1. Three routes, each priced from its road pieces (max 80 km/h)', async () => {
    await p.goto(BASE + 'index.html'); await p.waitForTimeout(1500);
    await p.fill('#customerName', 'Route Test'); await p.fill('#customerPhone', '780-555-0102'); await p.fill('#addressInput', '53.40, -113.30');
    await p.check('.species-cb[value="Birch"]'); await p.click('#btnCalculate');
    await p.waitForSelector('text=$1658', { timeout: 15000 });
    check(/legs\.steps\.distanceMeters/.test(asked || '') && /legs\.steps\.staticDuration/.test(asked || ''), 'Google is asked for the road pieces');
    const pills = await p.$$eval('#results .route-pill', a => a.map(x => x.textContent.trim()));
    eq(pills.length, 3, 'three route options shown');
    check(/55\.0 km · truck 45 min/.test(pills[0]) && /50\.0 km · truck 50 min · slowest/.test(pills[1]) && /64\.0 km · truck 48 min/.test(pills[2]), 'truck time per route, slowest marked (' + pills.join(' | ') + ')');
    check(/sel/.test(await p.$eval('#results .route-pill', x => x.className)), 'route 1 (Google\'s main route) selected');
    const head = await p.textContent('#results .location-header');
    check(/55\.0 km/.test(head) && /truck 45 min each way/.test(head), 'header: ' + head.replace(/\s+/g, ' ').trim());
    check(/Cycle time: the slowest route \(1h 40m driving, round trip\)/.test(await p.textContent('#results')), 'says cycle time uses the slowest route');
    check(!(await p.$('text=$1642')), 'old price (km ÷ speed, $1642) is gone');
  });

  await agroup('Q2. Book route 1: price = route 1, cycle time = the slowest route', async () => {
    await p.click('text=$1658'); await p.click('#btnBookLoad'); await p.waitForSelector('#notesModal.show'); await p.waitForTimeout(300); await p.click('#btnNotesOk'); await p.waitForTimeout(1500);
    const o = (bookings[0] || {}).options[0] || {};
    eq([Math.round(o.total * 100) / 100, o.km, o.driveHours, o.totalHours, o.duration], [1658.16, 55, 1.67, 2.67, '45 min'], 'booked: $1658.16, 55 km, cycle 1.67 h driving / 2.67 h total, trip 45 min');
    const l = seed.rt.get({ svc: 'loads', k: seed.key }).rows.find(x => x.customerName === 'Route Test') || {};
    eq([Math.round(Number(l.total) * 100) / 100, Number(l.driveHours), Number(l.totalHours), Number(l.billedHours)], [1658.16, 1.67, 2.67, 2.5], 'the same reached the sheet; billed hours 2.5 = route 1 (1.5 h driving + 1 h loading)');
    // what Billing invoices: billed hours x hourly + round-trip fuel + wood, + GST (invoices.html, same formula)
    const inv = Math.round((Number(l.billedHours) * 120 + (Number(l.km) * 2 / 100) * 45 * 1.6 + 20 * 60) * 1.05 * 100) / 100;
    eq(inv, 1658.16, 'an invoice from the booking comes to the quoted price');
  });

  await agroup('Q3. Pick route 3: price follows it, cycle time stays the slowest route', async () => {
    await p.click('#results .route-pill[data-route="2"]'); await p.waitForSelector('text=$1684', { timeout: 5000 });
    check(/64\.0 km/.test(await p.textContent('#results .location-header')), 'header now 64 km');
    await p.fill('#customerName', 'Route Test 3');
    check(await p.$eval('.price-chip.selected', x => /\$1684/.test(x.textContent)), 'the chosen option stays selected, now at the route 3 price'); await p.click('#btnBookLoad'); await p.waitForSelector('#notesModal.show'); await p.waitForTimeout(300); await p.click('#btnNotesOk'); await p.waitForTimeout(1500);
    const o = (bookings[1] || {}).options[0] || {};
    eq([Math.round(o.total * 100) / 100, o.km, o.driveHours, o.totalHours, o.billedHours], [1684.37, 64, 1.67, 2.67, 2.6], 'booked: $1684.37, 64 km, billed 2.6 h (route 3), cycle still 1.67 / 2.67 h');
  });

  await agroup('Q5. Dead-head: home base -> pickup km x $/km, shown as more hours', async () => {
    check(await p.$('#deadheadCb') && /Dead-head/.test(await p.textContent('#speciesFilter')), 'Dead-head box next to Split');
    await p.check('#deadheadCb'); await p.waitForTimeout(300);
    check(/set a dead-head rate in Settings first/.test(await p.textContent('#deadheadNote')), 'no rate yet: says to set one');
    await p.evaluate(() => showView('settings')); await p.waitForTimeout(300);
    check(!!(await p.$('#setDeadheadRate')), 'Settings has "Dead-head rate ($/km, home base -> pickup)"');
    await p.evaluate(() => { document.getElementById('setDeadheadRate').value = '2'; document.getElementById('btnSaveSettings').click(); }); await p.waitForTimeout(2500);   // the settings section is folded on this test device
    eq(seed.rt.get({ svc: 'sync', k: seed.key }).deadheadRate, 2, 'the rate is saved for the company');
    await p.evaluate(() => showView('quote')); await p.waitForTimeout(300);
    await p.click('#btnCalculate'); await p.waitForSelector('text=$1774', { timeout: 15000 });
    check(/incl\. dead-head 55\.0 km/.test(await p.textContent('#results')), 'price box says "incl. dead-head 55.0 km"');
    await p.fill('#customerName', 'Dead Head');
    if (!(await p.$('.price-chip.selected'))) await p.click('text=$1774');
    check(await p.$eval('.price-chip.selected', x => /\$1774/.test(x.textContent)), 'option selected at $1774');
    await p.click('#btnBookLoad'); await p.waitForSelector('#notesModal.show'); await p.waitForTimeout(300); await p.click('#btnNotesOk'); await p.waitForTimeout(1500);
    const o = bookings[bookings.length - 1].options[0], bd = o.bookingData || {};
    eq([Math.round(o.total * 100) / 100, o.billedHours, o.totalHours, o.driveHours], [1773.66, 3.4167, 2.67, 1.67], 'booked $1773.66; billed 3.4167 h (2.5 + $110 / $120); cycle time unchanged');
    eq([bd.deadhead && bd.deadhead.km, bd.deadhead && bd.deadhead.rate, bd.deadhead && bd.deadhead.charge], [55, 2, 110], 'booking details keep 55 km x $2 = $110');
    const l = seed.rt.get({ svc: 'loads', k: seed.key }).rows.find(x => x.customerName === 'Dead Head') || {};
    const sub = Number(l.billedHours) * 120 + (Number(l.km) * 2 / 100) * 45 * 1.6 + 20 * 60;
    eq(Math.round(sub * 1.05 * 100) / 100, 1773.66, 'invoice (billed hours x hourly + fuel + wood + GST) = the quote');
    eq(Math.round(sub / 20 * 100) / 100, 84.46, 'single-line invoice: $84.46 / t, dead-head divided in with the rest');
    await p.uncheck('#deadheadCb'); await p.waitForTimeout(800);
    check(!!(await p.$('text=$1658')) && !/incl\. dead-head/.test(await p.textContent('#results')), 'untick: back to $1658, no dead-head');
  });

  await agroup('Q4. Max speed changed in Settings: prices follow', async () => {
    await p.evaluate(() => { settings.speed = 100; saveSettings(); });
    await p.click('#btnCalculate'); await p.waitForTimeout(2500);
    const pills = await p.$$eval('#results .route-pill', a => a.map(x => x.textContent.trim()));
    check(/55\.0 km · truck 39 min/.test(pills[0]) && /64\.0 km · truck 38 min/.test(pills[2]) && /50\.0 km · truck 50 min · slowest/.test(pills[1]), 'at 100 km/h: highway faster, gravel unchanged (' + pills.join(' | ') + ')');
    check(/Max truck speed \(km\/h\)/.test(await p.textContent('label[for="setSpeed"]')), 'Settings label: "Max truck speed (km/h)"');
  });

  console.log('dialogs:', JSON.stringify(E.log.dialogs));
  const out = summary('QUOTE ROUTES v15.12');
  console.log(out.text);
  console.log('\npage errors:', JSON.stringify(E.log.pageErrors, null, 1));
  console.log('console errors:', JSON.stringify(E.log.consoleErrors.slice(0, 10), null, 1));
  await E.browser.close(); srv.close();
  process.exit(out.fail || out.err ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
