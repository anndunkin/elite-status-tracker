// Run on an isolated Windows CI runner, never on a user's machine.
const { _electron: electron } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = path.resolve('qa-evidence');
fs.mkdirSync(out, { recursive: true });
// installer.nsh sets $INSTDIR from $EXEDIR during customInit. Stage both
// versions beside the SAME directory instead of assuming /D overrides it.
const stagingDir = path.join(process.env.RUNNER_TEMP, 'elite-status-installer-test');
fs.mkdirSync(stagingDir, { recursive: true });
const installDir = path.join(stagingDir, 'Elite Status Tracker');
const executablePath = path.join(installDir, 'Elite Status Tracker.exe');
const installer = path.join(stagingDir, 'current-setup.exe');
fs.copyFileSync(path.resolve('dist-installer', fs.readdirSync('dist-installer').find(n => n.endsWith('.exe'))), installer);
const prior = process.env.PRIOR_INSTALLER ? path.join(stagingDir, 'previous-setup.exe') : null;
if (prior) fs.copyFileSync(process.env.PRIOR_INSTALLER, prior);
const report = [];
const record = message => { report.push(message); console.log(message); };
let dbPath;
let app;
async function launch(checkNew, seed = false) {
  app = await electron.launch({ executablePath, timeout: 60000 });
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: 'Status Dashboard' }).waitFor({ timeout: 60000 });
    const currentDb = await page.evaluate(() => window.api.file.currentPath());
    if (dbPath) assert.equal(currentDb, dbPath);
    dbPath = currentDb;
    if (seed) {
      await page.evaluate(async () => {
        const now = new Date();
        const year = now.getUTCFullYear();
        // American's status year runs March to February, so January and February
        // still belong to the year that began the previous March.
        const aaYear = now.getUTCMonth() <= 1 ? year - 1 : year;
        await window.api.trips.create({ label: 'Installer QA retention', start_date: `${aaYear}-04-01`, status: 'completed',
          entries: [{ program_id: 'aa', is_estimate: false, metric_values: { points: 25000 } }] });
        await window.api.trips.create({ label: 'Installer QA forecast', start_date: `${aaYear}-10-01`, status: 'planned',
          entries: [{ program_id: 'aa', is_estimate: true, metric_values: { points: 150000 } }] });
        await window.api.trips.create({ label: 'Installer QA top status', start_date: `${year}-04-01`, status: 'completed',
          entries: [{ program_id: 'dl', is_estimate: false, metric_values: { mqd: 30000 } }] });
        await window.api.lifetime.setStatus({ program_id: 'dl', tier_name: 'Platinum', achieved_date: null, notes: null });
      });
    } else {
      assert((await page.evaluate(() => window.api.trips.getAll())).some(t => t.label === 'Installer QA retention'));
    }
    if (checkNew) {
      await page.reload();
      await page.getByText('Actual earned', { exact: true }).first().waitFor();
      assert.equal(await page.getByRole('progressbar').count(), 14);
      assert.equal(await page.getByTestId('top-status-dl').textContent(), 'Top status achieved 🎉');
      assert.equal(await page.getByTestId('status-progress-dl').count(), 0);
      const delta = page.getByRole('button', { name: /Delta SkyMiles AIRLINE/i });
      assert.equal(await delta.getByText('★ Lifetime Platinum', { exact: true }).count(), 1);
      assert.equal(await delta.getByText('30,000 mqd', { exact: true }).count(), 2);
      assert.equal(await page.getByRole('progressbar', { name: 'American AAdvantage: actual earned', exact: true }).getAttribute('aria-valuenow'), '62');
      const aa = page.getByTestId('status-progress-aa');
      assert.equal(await aa.getByText('Next: Executive Platinum', { exact: true }).count(), 1);
      assert.equal(await aa.getByText('175,000 / 200,000 LPs', { exact: true }).count(), 1);
      assert.equal(await aa.getByText(/Requires:/).count(), 0);
      assert.equal(await aa.getByRole('listitem').count(), 0);
      assert.equal(await aa.getByTestId('tier-tick-aa-1').evaluate(e => e.style.left), '20%');
      assert.equal(await aa.getByTestId('tier-tick-aa-2').evaluate(e => e.style.left), '37.5%');
      assert.equal(await aa.getByTestId('tier-tick-aa-3').evaluate(e => e.style.left), '62.5%');
      assert.equal(await aa.getByTestId('projected-fill-aa').evaluate(e => e.style.width), '87.5%');
      assert.equal(await page.getByTestId('status-progress-hh').getByText('Requires: 10 nights OR 4 stays OR $2,500 spend', { exact: true }).count(), 2);
      // Theme persists across upgrade/reinstall. Normalize before capturing
      // each mode rather than assuming every launch starts in light mode.
      const themeToggle = page.getByTitle('Toggle theme');
      if (await page.evaluate(() => document.documentElement.classList.contains('dark'))) await themeToggle.click();
      await page.screenshot({ path: path.join(out, 'windows-dashboard-light.png'), animations: 'disabled' });
      await themeToggle.click();
      await page.screenshot({ path: path.join(out, 'windows-dashboard-dark.png'), animations: 'disabled' });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 640));
      // Native resizing is asynchronous; ResizeObserver positions the tier labels
      // on the following renderer layout. Assert the settled state, not that
      // transient frame with labels positioned for the previous window width.
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-testid^="status-progress-"]')].every(el => el.scrollWidth <= el.clientWidth),
      null, { timeout: 10000 });
      const overflow = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="status-progress-"]')].some(el => el.scrollWidth > el.clientWidth));
      assert.equal(overflow, false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await themeToggle.click();
      await themeToggle.click();
      await page.screenshot({ path: path.join(out, 'windows-dashboard-small.png'), animations: 'disabled' });
      await page.getByRole('button', { name: /American AAdvantage AIRLINE/i }).click();
      await page.getByRole('heading', { name: 'American AAdvantage' }).waitFor();
      const prefs = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
      assert.equal(prefs.contextIsolation, true);
      assert.equal(prefs.nodeIntegration, false);
      record('Packaged runtime: top-status celebration, lifetime badge and totals retained, remaining dual bars, forecast separation, navigation, minimum window size, and renderer isolation passed.');
    }
  } catch (error) {
    const page = await app.firstWindow();
    await page.screenshot({ path: path.join(out, 'windows-failure.png'), animations: 'disabled' }).catch(() => {});
    console.error('Layout diagnostics:', await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="status-progress-"]')].map(el => ({
        id: el.getAttribute('data-testid'), width: el.clientWidth, scrollWidth: el.scrollWidth,
      }))).catch(() => []));
    throw error;
  } finally { await app.close(); app = null; }
}
function install(file) {
  execFileSync(file, ['/S'], { timeout: 180000 });
  assert(fs.existsSync(executablePath));
}
(async () => {
  if (prior) {
    install(prior); await launch(false, true);
    record('Previous-version clean install and synthetic data creation passed.');
    install(installer); await launch(true);
    record('Upgrade from v1.8.1 preserved the database and trips.');
  } else { install(installer); await launch(true, true); record('Clean install passed.'); }
  install(installer); await launch(true);
  record('Same-version reinstall/repair preserved the database and trips.');
  const uninstaller = fs.readdirSync(installDir).find(n => /^Uninstall.*\.exe$/i.test(n));
  assert(uninstaller);
  execFileSync(path.join(installDir, uninstaller), ['/S'], { timeout: 180000 });
  for (let i = 0; i < 60 && fs.existsSync(executablePath); i++) await new Promise(r => setTimeout(r, 500));
  assert(!fs.existsSync(executablePath));
  assert(fs.existsSync(dbPath));
  record('Uninstall removed the application and preserved the database.');
  install(installer); await launch(true);
  record('Reinstall after uninstall reopened preserved trips.');
  fs.writeFileSync(path.join(out, 'windows-smoke-results.txt'), report.join('\n') + '\n');
})().catch(async err => {
  if (app) await app.close().catch(() => {});
  console.error(err); process.exitCode = 1;
});
