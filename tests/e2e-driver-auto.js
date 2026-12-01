'use strict';
// Driver phone (Android app / browser): automatic duty status from GPS and Trips from Dispatch.
//   node tests/e2e-driver-auto.js <site folder>
// GPS fixes are fed straight into the page (autoCheck) on a fake clock, so a 40-minute stop takes a second.
const path = require('path');
const { serve, setup } = require('./e2e-lib');
const { seedCompany } = require('./seed');
const { agroup, check, eq, summary } = require('./harness');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', 'site')), BASE = 'http://127.0.0.1:8147/';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };

(async () => {
  const srv = await serve(SITE, 8147);
  const seed = seedCompany(process.env.BACKEND || path.join(SITE, 'company-apps-script.gs'));
  // a load booked in the office and assigned to Dave, not started in Dispatch yet (so no Load ID)
  const L = (b) => seed.rt.post({ svc: 'loads', k: seed.key }, Object.assign({ dev: 'SEED', adminToken: seed.at }, b));
  await agroup('D0. Office books a load and assigns it to Dave', async () => {
  L({ timestamp: new Date().toISOString(), customerName: 'Assigned Annie', phone: '780-555-0199', address: '53.40, -113.30', bookingId: 'BKA', options: [{ location: 'North Block', species: 'Spruce', truck: 'Tandem', tonnes: 10, cords: 6.7, km: 55, total: 820, quotedTotal: 800, requestedDate: '2026-12-01', product: 'Logs' }] });
  eq(L({ action: 'assignLoad', find: { bookingId: 'BKA-1' }, unitId: 'TU1', driverName: 'Dave' }).status, 'ok', 'office assigns the load to Dave');
  });

  const E = await setup({ rt: seed.rt });
  const c = await E.newContext(PHONE), p = await c.newPage(); E.watch(p, 'driver');
  p.__dialog = d => d.accept();

  await agroup('D1. Driver logs in and starts a shift', async () => {
    await p.goto(BASE + 'index.html'); await p.waitForSelector('#kfSignIn');
    await p.fill('#kfsCoName', 'Test Forestry'); await p.click('#kfsPerson'); await p.waitForURL(/drivers\.html/);
    await p.waitForSelector('#lgName option:has-text("Dave")', { state: 'attached', timeout: 8000 });
    await p.selectOption('#lgName', 'Dave'); await p.fill('#lgPass', '1234'); await p.click('#lgGo');
    await p.waitForSelector('#stUnit'); await p.selectOption('#stUnit', 'Tandem'); await p.fill('#stOdo', '100050'); await p.check('#stOdoOk'); await p.click('#stGo');
    await p.waitForTimeout(2000);
    // the pre-trip is its own flow (tested in e2e-flows); here it is just marked done
    const ok = await p.evaluate(() => { shift.pretrip = { done: true, at: new Date().toISOString(), items: {}, defects: false }; saveShiftLocal(); return !!shift && typeof autoCheck === 'function'; });
    check(ok, 'open shift with the auto-status code loaded');
  });

  // fake clock + GPS helpers inside the page
  await p.evaluate(() => {
    window.__T = Date.now(); const realNow = Date.now.bind(Date); window.__off = 0; Date.now = () => window.__T + window.__off;
    window.__toasts = []; const t0 = window.toast; window.toast = (h, b) => { window.__toasts.push(String(h).replace(/<[^>]+>/g, '')); };
    window.__fix = (lat, lon, kph, acc) => { const f = { lat, lon, at: new Date(Date.now()).toISOString(), acc: acc == null ? 20 : acc, kph }; lastPos = f; autoCheck(f); };
    window.__evs = () => shift.events.map(e => ({ s: e.s, auto: e.auto || '', min: Math.round((Date.parse(e.t) - window.__T) / 60000) }));
    window.__min = m => { window.__off = m * 60000; };
    void realNow; void t0;
  });
  const fx = (lat, lon, kph, acc) => p.evaluate(a => window.__fix(...a), [lat, lon, kph, acc]);
  const at = m => p.evaluate(x => window.__min(x), m);
  const tick = () => p.evaluate(() => stoppedCheck(Date.now()));
  const status = () => p.evaluate(() => curStatus());
  const evs = () => p.evaluate(() => window.__evs());
  const drive = async (m, lat, lon) => { await at(m); await fx(lat, lon, 70); await at(m + 0.05); await fx(lat + 0.0005, lon, 70); };
  // parked truck, driver walking around with the phone: readings wander up to ~80 m around the spot (inside the 100 m stop radius)
  const WANDER = [[0, 0], [0.0007, 0], [0, 0.0012], [-0.0006, 0.0003], [0.0004, -0.001], [0, 0]];
  const parkedWander = async (from, to, lat, lon, every) => { for (let m = from, i = 0; m <= to; m += every || 1, i++) { const w = WANDER[i % WANDER.length]; await at(m); await fx(lat + w[0], lon + w[1], 0, 40); await tick(); } };

  await agroup('D2. Driving, then stopped 15 min -> On Duty, 30 min -> Off Duty (walking around within 100 m)', async () => {
    await drive(1, 53.5, -113.5);
    eq(await status(), 'D', 'two readings at 70 km/h -> Driving');
    await parkedWander(2, 14, 53.6, -113.4);
    eq(await status(), 'D', 'still Driving before 15 min stopped');
    await parkedWander(15, 18, 53.6, -113.4);
    eq(await status(), 'ON', 'stopped 15 min (walking around within 100 m) -> On Duty (not driving)');
    const on = (await evs()).filter(e => e.auto === 'stop').pop() || {};
    check(on.min >= 1 && on.min <= 3, 'On Duty is back-dated to when the truck stopped (minute ' + on.min + ')');
    const txt = await p.evaluate(() => stopText());
    check(/Off Duty at 30 min/.test(txt), 'shift screen shows the stop timer ("' + txt + '")');
    await parkedWander(19, 33, 53.6, -113.4);
    eq(await status(), 'OFF', 'stopped 30 min -> Off Duty');
    const ev = await evs();
    eq(ev.filter(e => e.auto === 'stop').length, 0, 'the same entry became Off Duty (no extra On Duty left behind)');
    check(ev.some(e => e.auto === 'stopoff' && e.min >= 1 && e.min <= 3), 'Off Duty starts when the truck stopped');
  });

  await agroup('D3. Phone asleep: the stop is caught up when GPS comes back', async () => {
    await drive(40, 53.5, -113.5);
    eq(await status(), 'D', 'Driving again');
    await at(41); await fx(53.7, -113.3, 0); await at(42); await fx(53.7, -113.3, 0); await tick();
    // nothing for 40 minutes (screen off / app closed), the next tick alone must not invent a stop
    await at(60); await tick();
    eq(await status(), 'D', 'no GPS for a while: no stop is logged from guesses');
    await at(83); await fx(53.7, -113.3, 0); await tick();
    eq(await status(), 'OFF', 'GPS back, truck still there after 40 min -> Off Duty straight away');
    check((await evs()).some(e => e.auto === 'stopoff' && e.min >= 40 && e.min <= 42), 'Off Duty from when it stopped');
  });

  await agroup('D4. Slow moving (yard, landing) is not a stop; a short stop is not logged', async () => {
    await drive(90, 53.5, -113.5);
    for (let m = 91, i = 0; m <= 110; m++, i++) { await at(m); await fx(53.8 + i * 0.002, -113.2, 15); await tick(); }   // 15 km/h, ~200 m per minute
    eq(await status(), 'D', 'creeping at 15 km/h for 20 min stays Driving');
    await parkedWander(111, 120, 53.9, -113.1);
    await drive(121, 53.95, -113.0);
    eq(await status(), 'D', 'a 10-minute stop stays Driving');
    eq((await evs()).filter(e => e.min > 90 && e.s !== 'D').length, 0, 'nothing else logged');
  });

  await agroup('D5. Left after a long stop while GPS was sparse: stop is settled, then Driving', async () => {
    await parkedWander(122, 140, 54.0, -113.0, 3);      // a fix every 3 minutes
    eq(await status(), 'ON', 'stop with a fix every 3 min -> On Duty at 15 min');
    await drive(141, 54.2, -113.0);
    eq(await status(), 'D', 'drives off -> Driving');
    const e5 = await evs(); check(e5.some(e => e.min >= 122 && e.min <= 124 && e.s === 'ON'), 'the On Duty stop stays in the log', JSON.stringify(e5.slice(-4)));
  });

  await agroup('D6. Trips from Dispatch shows the load the office assigned (no Load ID yet)', async () => {
    await p.evaluate(() => { Date.now = Date.prototype.constructor.now; });
    await p.evaluate(() => { closeSheet && closeSheet(); renderShiftHome(); });
    await p.click('#aTrips'); await p.waitForTimeout(1500);
    const txt = await p.textContent('#tpList');
    check(/Assigned Annie/.test(txt) && /assigned to you/.test(txt), 'assigned load listed ("' + txt.slice(0, 120) + '")');
    check(!/Could not load Dispatch/.test(txt), 'no false "Could not load Dispatch" warning on a driver phone');
    await p.check('#tpList input[type=checkbox]'); await p.click('#tpDone'); await p.waitForTimeout(800);
    const tr = await p.evaluate(() => shift.trips.map(t => [t.loadId, t.bookingId, t.customer]));
    eq(tr, [['BKA-1', 'BKA-1', 'Assigned Annie']], 'trip kept under the booking id until Dispatch starts it');
    // Dispatch starts it: it gets a Load ID; the phone picks it up the next time trips are opened
    eq(L({ action: 'updateStatus', bookingId: 'BKA-1', customerName: 'Assigned Annie', status: 'Started', loadId: 'TF-2026-1201-01' }).status, 'ok', 'Dispatch starts the load');
    await p.click('#aTrips'); await p.waitForTimeout(1500);
    eq(await p.evaluate(() => shift.trips.map(t => t.loadId)), ['TF-2026-1201-01'], 'trip takes the Load ID once Dispatch starts the load');
    check(await p.isChecked('#tpList input[type=checkbox]'), 'still ticked');
  });

  const out = summary('DRIVER AUTO STATUS + TRIPS');
  console.log(out.text);
  console.log('\npage errors:', JSON.stringify(E.log.pageErrors, null, 1));
  console.log('console errors:', JSON.stringify(E.log.consoleErrors.slice(0, 10), null, 1));
  await E.browser.close(); srv.close();
  process.exit(out.fail || out.err ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
