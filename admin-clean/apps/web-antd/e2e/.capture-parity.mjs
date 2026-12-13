import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const OUT = 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/parity';
const baseline = JSON.parse(fs.readFileSync(OUT + '/target-baseline.json', 'utf8'));

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' },
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForTimeout(6000);

const capture = () =>
  page.evaluate(() => {
    const main = document.querySelector('main.content') ?? document.body;
    const flat = (s) => String(s ?? '').replaceAll(/\s+/g, ' ').trim();
    const buttons = [...main.querySelectorAll('button, a.btn, a.rv-btn, a.crm-btn, a.crm-nav-btn')]
      .map((el) => flat(el.innerText || el.getAttribute('aria-label') || ''))
      .filter(Boolean);
    const selects = [...main.querySelectorAll('.ant-select')].map((el) => {
      const sel = el.querySelector('.ant-select-selection-placeholder, .ant-select-selection-item');
      return flat(sel?.textContent ?? '');
    });
    const inputs = [...main.querySelectorAll('input')].map((el) => el.getAttribute('placeholder') ?? '').filter(Boolean);
    const headings = [...main.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((el) => flat(el.innerText));
    const tables = [...main.querySelectorAll('table')].map((t) => ({
      cols: [...t.querySelectorAll('thead th')].map((th) => flat(th.innerText)),
      rows: t.querySelectorAll('tbody tr').length,
    }));
    return { buttons, selects, inputs, headings, tables, text: flat(main.innerText).slice(0, 6000) };
  });

const norm = (s) => String(s ?? '').replaceAll(/\s+/g, ' ').trim();
const report = {};
for (const [name, base] of Object.entries(baseline)) {
  if (base.missing) continue;
  await page.goto(BASE + '/#' + base.route, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);
  const local = await capture();
  const localText = norm(local.text);
  const contains = (label) => localText.includes(norm(label));
  const missingButtons = base.buttons.filter((b) => norm(b).length > 1 && !contains(b));
  const missingForms = base.formLabels.filter((b) => norm(b).length > 1 && !contains(b));
  const targetCols = [...new Set(base.tables.flatMap((t) => t.cols))].filter((c) => norm(c).length > 1);
  const localCols = [...new Set(local.tables.flatMap((t) => t.cols))];
  const missingCols = targetCols.filter((c) => !localCols.some((lc) => norm(lc).includes(norm(c))));
  const missingPills = base.pills.filter((p) => norm(p).length > 1 && !contains(p));
  report[name] = {
    route: base.route,
    targetUrl: base.targetUrl,
    missingButtons,
    missingForms,
    missingCols,
    missingPills,
    localButtons: [...new Set(local.buttons)].slice(0, 40),
  };
  console.log(name, 'btn-', missingButtons.length, 'form-', missingForms.length, 'col-', missingCols.length, 'pill-', missingPills.length);
}
fs.writeFileSync(OUT + '/local-gaps.json', JSON.stringify(report, null, 1), 'utf8');
await browser.close();