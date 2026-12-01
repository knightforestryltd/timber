'use strict';
// Driver phone v15.10: stopped = within 100 m, first Driving at home base = leave base, stopped within 500 m of a pickup /
// customer = loading / unloading (On Duty, never Off Duty), home base Off Duty after 30 min even when it is also a pickup.
//   node tests/e2e-driver-v2.js <site folder>
const path = require('path');
const { serve, setup } = require('./e2e-lib');
const { seedCompany } = require('./seed');
const { agroup, check, eq, summary } = require('./harness');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', 'site')), BASE = 'http://127.0.0.1:8148/';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
// seed: home base 53.5,-113.5 (= the Home Yard pickup), North Block pickup 53.6,-113.4. Customer below at 53.40,-113.30.
const HOME = [53.5, -113.5], PICK = [53.6, -113.4], CUST = [53.4, -113.3];

(async () => {
  const srv = await serve(SITE, 8148);
  const seed = seedCompany(process.env.BACKEND || path.join(SITE, 'company-apps-script.gs'));
  const L = (b) => seed.rt.post({ svc: 'loads', k: seed.key }, Object.assign({ dev: 'SEED', adminToken: seed.at }, b));
  L({ timestamp: new Date().toISOString(), customerName: 'Assigned Annie', phone: '780-555-0199', address: CUST.join(', '), bookingId: 'BKA', options: [{ location: 'North Block', species: 'Spruce', truck: 'Tandem', tonnes: 10, cords: 6.7, km: 55, total: 820, quotedTotal: 800, requestedDate: '2026-12-01', product: 'Logs' }] });
  L({ action: 'assignLoad', find: { bookingId: 'BKA-1' }, unitId: 'TU1', driverName: 'Dave' });
  const E = await setup({ rt: seed.rt });
  const c = await E.newContext(Object.assign({ geolocation: { latitude: HOME[0], longitude: HOME[1] } }, PHONE)), p = await c.newPage(); E.watch(p, 'driver');
  p.__dialog = d => d.accept();

  await agroup('V0. Driver logs in at home base and starts a shift', async () => {
    await p.goto(BASE + 'index.html'); await p.waitForSelector('#kfSignIn');
    await p.fill('#kfsCoName', 'Test Forestry'); await p.click('#kfsPerson'); await p.waitForURL(/drivers\.html/);
    await p.waitForSelector('#lgName option:has-text("Dave")', { state: 'attached', timeout: 8000 });
    await p.selectOption('#lgName', 'Dave'); await p.fill('#lgPass', '1234'); await p.click('#lgGo');
    await p.waitForSelector('#stUnit'); await p.selectOption('#stUnit', 'Tandem'); await p.fill('#stOdo', '100050'); await p.check('#stOdoOk'); await p.click('#stGo');
    await p.waitForTimeout(2000);
    const st = await p.evaluate(() => { shift.pretrip = { done: true, at: new Date().toISOString(), items: {}, defects: false }; saveShiftLocal(); return { base: ctx && ctx.base, open: !!shift }; });
    check(st.open && st.base && Math.abs(st.base.lat - 53.5) < 1e-6, 'shift open; home base known to the phone (' + JSON.stringify(st.base) + ')');
  });

  await p.evaluate(() => {
    window.__T = Date.now(); window.__off = 0; Date.now = () => window.__T + window.__off;
    window.__toasts = []; window.toast = h => { window.__toasts.push(String(h).replace(/<[^>]+>/g, '')); };
    window.__fix = (lat, lon, kph, acc) => { const f = { lat, lon, at: new Date(Date.now()).toISOString(), acc: acc == null ? 20 : acc, kph }; lastPos = f; autoCheck(f); };
    window.__m = iso => Math.round((Date.parse(iso) - window.__T) / 60000);
    window.__evs = () => shift.events.map(e => ({ s: e.s, auto: e.auto || '', label: e.label, min: window.__m(e.t) }));
    window.__stages = i => { const t = shift.trips[i]; return t ? Object.fromEntries((t.stages || []).map(g => [g.k, window.__m(g.t) + (g.e ? 'e' : '')])) : null; };
  });
  const fx = (pt, kph, dLat, dLon) => p.evaluate(a => window.__fix(...a), [pt[0] + (dLat || 0), pt[1] + (dLon || 0), kph, 20]);
  const at = m => p.evaluate(x => { window.__off = x * 60000; }, m);
  const tick = () => p.evaluate(() => stoppedCheck(Date.now()));
  const status = () => p.evaluate(() => curStatus());
  const last = () => p.evaluate(() => { const e = lastEvent(); return { s: e.s, label: e.label, auto: e.auto || '', min: window.__m(e.t) }; });
  const stages = i => p.evaluate(x => window.__stages(x), i);
  const drive = async (m, pt) => { await at(m); await fx(pt, 70); await at(m + 0.05); await fx(pt, 70, 0.0005); };
  const WALK = [[0, 0], [0.0006, 0], [0, 0.0012], [-0.0006, 0.0003], [0.0004, -0.001]];   // walking around: up to ~80 m
  const stay = async (from, to, pt, every) => { for (let m = from, i = 0; m <= to; m += every || 1, i++) { const w = WALK[i % WALK.length]; await at(m); await fx(pt, 0, w[0], w[1]); await tick(); } };

  await agroup('V1. (fix 2) First Driving at home base = Leave base of the first trip, even when the trip is ticked later', async () => {
    await stay(0, 3, HOME);
    await drive(4, HOME);
    eq(await status(), 'D', 'drives off from home base -> Driving');
    eq(await p.evaluate(() => window.__m(shift.leftBase)), 4, 'the phone notes when it left home base (minute 4)');
    await drive(8, [53.55, -113.45]);
    // the trip is ticked after leaving base
    await p.evaluate(() => { renderShiftHome(); });
    await p.click('#aTrips'); await p.waitForTimeout(1500);
    await p.check('#tpList input[type=checkbox]'); await p.click('#tpDone'); await p.waitForTimeout(600);
    // positions as the server would give them (the mock has no map look-ups)
    await p.evaluate(([pk, cu]) => { shift.trips[0].geo = { pLat: pk[0], pLon: pk[1], cLat: cu[0], cLon: cu[1] }; saveShiftLocal(); }, [PICK, CUST]);
    eq((await stages(0)).leave, '4', 'Leave base = minute 4 (the first Driving), not when the trip was ticked');
  });

  await agroup('V2. (fixes 3 + 4) Stopped within 500 m of the pickup = loading, On Duty the whole time', async () => {
    await drive(15, [53.58, -113.42]);
    await stay(20, 70, [PICK[0] + 0.004, PICK[1]]);             // ~450 m from the pickup, 50 minutes
    const st = await stages(0);
    eq(st.pickup, '20', 'At pickup stamped from when the truck stopped (minute 20)');
    const e = await last();
    eq([e.s, e.label, e.min], ['ON', 'On Duty (loading)', 20], 'On Duty (loading) from minute 20');
    eq(await status(), 'ON', 'still On Duty after 50 minutes loading (never switched to Off Duty)');
    check(/stays On Duty/.test(await p.evaluate(() => stopText())), 'screen says it stays On Duty');
    await drive(71, [53.65, -113.4]);
    eq((await stages(0)).loaded, '71', 'Loaded / leaving stamped when the truck drove away');
  });

  await agroup('V3. (fix 3) Driving past the customer within 500 m does not count; stopping there = unloading', async () => {
    await drive(80, [CUST[0] + 0.002, CUST[1]]);               // ~220 m from the customer at 70 km/h
    await drive(81, [CUST[0] - 0.05, CUST[1]]);
    check(!(await stages(0)).customer, 'no "At customer" from driving past');
    await drive(85, [CUST[0] + 0.01, CUST[1]]);
    await stay(90, 100, [CUST[0] + 0.003, CUST[1] + 0.002]);  // ~370 m from the customer
    eq((await stages(0)).customer, '90', 'At customer from when the truck stopped (minute 90)');
    const e = await last();
    eq([e.s, e.label], ['ON', 'On Duty (unloading)'], 'On Duty (unloading)');
    await drive(101, [53.45, -113.4]);
    eq((await stages(0)).unloaded, '101', 'Unloaded when it drove away');
  });

  await agroup('V4. (fix 7) Home base is also a pickup: stopped there 30 min -> Off Duty', async () => {
    // a second trip whose pickup is the Home Yard = home base
    await p.evaluate(h => { shift.trips.push({ loadId: 'HY-1', customer: 'Yard load', location: 'Home Yard', geo: { pLat: h[0], pLon: h[1], cLat: 53.3, cLon: -113.2 }, stages: [] }); saveShiftLocal(); }, HOME);
    await drive(110, [53.52, -113.48]);
    await stay(112, 146, HOME);
    eq((await stages(0)).back, '112', 'trip 1: Back at base');
    const e = await last();
    eq([e.s, e.auto, e.min], ['OFF', 'stopoff', 112], 'Off Duty from when the truck stopped at home base');
    check(!(await stages(1)).pickup, 'trip 2 (pickup at home base): no "At pickup" while parked at base');
  });

  await agroup('V5. Leaving home base with a load from the Home Yard: leave + pickup + loaded together', async () => {
    await drive(150, HOME);
    await drive(152, [53.45, -113.45]);
    const st = await stages(1);
    eq([st.leave, st.pickup, st.loaded], ['152', '152', '152'], 'trip 2 left base loaded (' + JSON.stringify(st) + ')');
  });

  await agroup('V6. (fix 1) Stopped = within 100 m: walking around keeps the stop; walking 150 m away restarts it', async () => {
    const X = [54.0, -113.0];
    await drive(160, [53.9, -113.0]);
    await stay(162, 178, X);
    eq(await status(), 'ON', 'walking around within 100 m for 16 min -> On Duty');
    const a0 = await p.evaluate(() => anchor.at);
    await at(179); await fx(X, 4, 0.00135); await at(180); await fx(X, 0); await tick();     // one reading 150 m away, then back
    eq(await p.evaluate(() => anchor.at), a0, 'a single reading 150 m away does not restart the stop');
    await at(181); await fx(X, 4, 0.00135); await at(182); await fx(X, 4, 0.0014); await tick();
    check(await p.evaluate(a => anchor.at !== a, a0), 'two readings 150 m away (walking) restart the stop');
    await stay(183, 200, [X[0] + 0.00135, X[1]]);
    eq(await status(), 'ON', 'the On Duty that was logged stays; no Off Duty because the stop restarted');
  });

  const out = summary('DRIVER v15.10 (stopped 100 m, leave base, loading zones, home base)');
  console.log(out.text);
  console.log('\npage errors:', JSON.stringify(E.log.pageErrors, null, 1));
  console.log('console errors:', JSON.stringify(E.log.consoleErrors.slice(0, 10), null, 1));
  await E.browser.close(); srv.close();
  process.exit(out.fail || out.err ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
