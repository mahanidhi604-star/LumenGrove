// tests/e2e-sensor-dashboard.js - Playwright E2E verification (Simulated mode only)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const PORT = 3199;
const ARTIFACT_DIR = process.env.ARTIFACT_DIR || path.join(__dirname, '..', '.scratch', 'e2e-screenshots');
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

function waitServer(url, retries = 25) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      http.get(url, () => resolve()).on('error', () => {
        if (n <= 0) return reject(new Error('Server failed to start'));
        setTimeout(() => attempt(n - 1), 200);
      });
    };
    attempt(retries);
  });
}

(async () => {
  const server = spawn('node', ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore'
  });

  let browser;
  try {
    await waitServer(`http://127.0.0.1:${PORT}/`);
    const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    browser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync(edgePath) ? edgePath : undefined
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
    const page = await context.newPage();

    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto(`http://127.0.0.1:${PORT}/#admin-login`, { waitUntil: 'domcontentloaded' });
    // Sign in as Demo Super Admin (runs strictly in Simulated mode)
    await page.evaluate(() => window.loginDemoStaff('super_admin'));
    await page.waitForSelector('.sd-shell', { timeout: 5000 });

    // 1. Live tab assertions
    assert.ok(await page.isVisible('#sd-uplot-mount canvas'), 'uPlot canvas should render on Live tab');
    assert.ok(await page.isDisabled('.sd-mode-toggle button:nth-child(2)'), 'Live button must be disabled for Demo staff');

    // Window switching
    await page.click('button:has-text("1 h")');
    await page.waitForTimeout(150);
    await page.click('button:has-text("24 h")');
    await page.waitForTimeout(150);
    await page.click('button:has-text("5 min")');

    // Pause / Resume
    await page.click('#sd-pause-btn');
    assert.match(await page.textContent('#sd-pause-btn'), /Resume/);
    await page.click('#sd-pause-btn');
    assert.match(await page.textContent('#sd-pause-btn'), /Pause/);

    // Scenario trigger (Overheat)
    await page.click('button:has-text("Overheat")');
    await page.waitForTimeout(200);
    const ptStatus = await page.textContent('#sd-side-st-pack_temp');
    assert.match(ptStatus, /Critical/i, 'Overheat scenario must trigger Critical status on pack_temp');

    // Channel selection
    await page.click('.sd-side-item:has-text("Solar Charger Voltage")');
    await page.waitForTimeout(150);
    assert.match(await page.textContent('.sd-ch-title'), /Solar Charger Voltage/);
    await page.click('.sd-side-item:has-text("Pack Voltage")');

    // Language switch (en -> kn -> hi -> en)
    await page.selectOption('select[aria-label="Language"]', 'kn');
    await page.waitForTimeout(150);
    assert.match(await page.textContent('.sd-tab.active'), /ಲೈವ್/);
    await page.selectOption('select[aria-label="Language"]', 'hi');
    await page.waitForTimeout(150);
    assert.match(await page.textContent('.sd-tab.active'), /लाइव/);
    await page.selectOption('select[aria-label="Language"]', 'en');
    await page.waitForTimeout(150);

    // Theme switch to Amber Sun and back to Olive Night
    await page.selectOption('select[aria-label="Theme"]', 'amber');
    await page.waitForTimeout(200);
    assert.equal(await page.getAttribute('html', 'data-t'), 'amber');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'sd_live_amber.png') });
    await page.selectOption('select[aria-label="Theme"]', 'olive');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'sd_live_olive.png') });

    // 2. Overview tab
    await page.click('.sd-tab:has-text("Overview")');
    await page.waitForSelector('.sd-tile-grid', { timeout: 3000 });
    assert.ok(await page.isVisible('#sd-geofence-canvas'), 'Geofence map canvas visible on Overview');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'sd_overview.png') });

    // 3. Operations tab + Placeholder Notice + CSV Export
    await page.click('.sd-tab:has-text("Operations")');
    await page.waitForSelector('#sd-csv-btn', { timeout: 3000 });
    assert.ok(await page.isVisible('.sd-notice-warn'), 'Placeholder rating notice visible until edited');

    const fleetOverflow = await page.evaluate(() => {
      const tbl = document.querySelector('.datav-fleet-table');
      if (!tbl) return { missing: true };
      const tw = tbl.closest('.tw');
      return {
        missing: false,
        tableOverflow: tbl.scrollWidth > tbl.clientWidth,
        twOverflow: tw ? tw.scrollWidth > tw.clientWidth : false,
        tblScroll: tbl.scrollWidth,
        tblClient: tbl.clientWidth,
        twScroll: tw ? tw.scrollWidth : null,
        twClient: tw ? tw.clientWidth : null
      };
    });
    assert.equal(fleetOverflow.missing, false, 'Fleet Summary table should exist');
    assert.equal(fleetOverflow.tableOverflow, false, `Fleet Summary table has horizontal overflow: ${JSON.stringify(fleetOverflow)}`);
    assert.equal(fleetOverflow.twOverflow, false, `Fleet Summary .tw wrapper has horizontal overflow: ${JSON.stringify(fleetOverflow)}`);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#sd-csv-btn')
    ]);
    assert.match(download.suggestedFilename(), /^lumengrove_library_.*\.csv$/);
    const csvPath = await download.path();
    const csvText = fs.readFileSync(csvPath, 'utf8');
    assert.match(csvText, /^ts_unix,iso_time,station_id,channel,value,unit,status/);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'sd_operations_olive.png'), fullPage: true });
    await page.selectOption('select[aria-label="Theme"]', 'amber');
    await page.waitForTimeout(200);
    assert.equal(await page.getAttribute('html', 'data-t'), 'amber');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'sd_operations_amber.png'), fullPage: true });
    await page.selectOption('select[aria-label="Theme"]', 'olive');
    await page.waitForTimeout(200);

    // 4. Geofence tab
    await page.click('.sd-tab:has-text("Geofence")');
    await page.waitForSelector('#gf-leaflet-map', { timeout: 4000 });
    await page.waitForSelector('.gf-bank-row', { timeout: 4000 });
    assert.ok(await page.isVisible('#gf-centre-btn'), 'Centre map button visible on Geofence tab');
    assert.ok(await page.isVisible('#gf-history-body tr'), 'Selected bank history table populated');
    await page.click('#gf-centre-btn');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'gf_tab_olive.png') });

    // 5. Complaints tab
    await page.click('.sd-tab:has-text("Complaints")');
    await page.waitForSelector('#datav-complaints-list', { timeout: 3000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'sd_complaints_olive.png') });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('✓ Playwright E2E Sensor Dashboard tests passed (Live, Overview, Operations, Complaints, Windowing, Pause, Scenarios, Themes, CSV Export)');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})();
