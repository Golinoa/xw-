import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const ORG = '7c448f21-b953-4060-9f56-a7b6bceeffb0';
const browser = await chromium.launch({ headless: true, channel: 'chrome', proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' } });
const page = await browser.newPage();
let auth = '';
page.on('request', (r) => { if (!auth && r.url().includes('/api/')) { const h = r.headers(); if (h.authorization) auth = h.authorization; } });
const api = (path, init = {}) => page.evaluate(async ({ path, init, ORG, auth }) => {
  const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', Authorization: auth, 'X-Organization-ID': ORG, ...(init.headers ?? {}) } });
  return { status: res.status, body: await res.json().catch(() => null) };
}, { path, init, ORG, auth });
await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForTimeout(7000);
const list = await api('/api/finance-applications?page=1&pageSize=50&status=pending');
console.log('LIST', list.status, 'total=', list.body?.total);
const items = (list.body?.items ?? []).filter((i) => i.status === 'pending');
for (const item of items) {
  const res = await api('/api/finance-applications/' + item.id + '/withdraw', { method: 'POST', body: JSON.stringify({ reason: 'P0 验收清场撤回', version: item.version }) });
  console.log('WITHDRAW', item.id.slice(0, 8), item.kind, item.amount, res.status, res.body?.code ?? 'ok');
}
const left = await api('/api/finance-applications?page=1&pageSize=50&status=pending');
const rejected = await api('/api/finance-applications?page=1&pageSize=50&status=rejected');
console.log('PENDING_LEFT', left.body?.total, 'REJECTED', rejected.body?.total);
await browser.close();
