
const { chromium } = require('@playwright/test');
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const p = await b.newPage();
  const errs = [];
  p.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0,300)); });
  p.on('pageerror', e => errs.push('PAGEERROR ' + String(e).slice(0,300)));
  await p.goto('http://127.0.0.1:5330/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await p.waitForTimeout(5000);
  console.log('URL', p.url());
  const body = (await p.locator('body').innerText()).slice(0, 400).replace(/\n+/g, ' | ');
  console.log('BODY', body);
  console.log('ERRS', JSON.stringify(errs.slice(0, 8), null, 1));
  await b.close();
})().catch(e => { console.log('FATAL', String(e).slice(0,400)); process.exit(1); });
