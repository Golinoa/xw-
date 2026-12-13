import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const browser = await chromium.launch({ headless: true, channel: 'chrome', proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' } });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
let auth = null;
let org = null;
page.on('request', (req) => {
  if (req.url().includes('/api/')) {
    const h = req.headers();
    if (h.authorization && !auth) auth = h.authorization;
    if (h['x-organization-id'] && !org) org = h['x-organization-id'];
  }
});
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(6000);
  const h = { Authorization: auth, 'Content-Type': 'application/json', 'X-Organization-ID': org };
  const w = await page.request.post(BASE + '/api/finance-applications/544e2860-fdc1-4fc0-9984-be5e0e0363ad/withdraw', { headers: h, data: { reason: '1:1 对齐验收完成，撤回测试数据', version: 1 } });
  console.log('WITHDRAW', w.status(), JSON.stringify(await w.json()).slice(0, 220));
  const list = await page.request.get(BASE + '/api/finance-applications?page=1&pageSize=20&status=pending', { headers: h });
  const body = await list.json();
  console.log('PENDING_TOTAL', body.total);
  const rec = await page.request.get(BASE + '/api/receivables?page=1&pageSize=20', { headers: h });
  const rb = await rec.json();
  console.log('RECEIVABLE_PENDING', (rb.items ?? []).map((i) => i.name + '=' + i.pendingAmount).join(', '));
} catch (error) {
  console.log('ERROR', String(error).slice(0, 600));
} finally {
  await browser.close();
}
