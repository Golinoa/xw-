import { chromium } from 'playwright';

const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const ORG = '7c448f21-b953-4060-9f56-a7b6bceeffb0';
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' },
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
let auth = '';
page.on('request', (r) => {
  if (!auth && r.url().includes('/api/')) {
    const h = r.headers();
    if (h.authorization) auth = h.authorization;
  }
});
const api = (path, init = {}) =>
  page.evaluate(
    async ({ path, init, ORG, auth }) => {
      const res = await fetch(path, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: auth,
          'X-Organization-ID': ORG,
          ...(init.headers ?? {}),
        },
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { path, init, ORG, auth },
  );
const has = (list, id) => (list?.items ?? []).some((item) => item.id === id);

try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  console.log('AUTH', auth ? 'captured' : 'missing');

  const created = await api('/api/finance-applications', {
    method: 'POST',
    body: JSON.stringify({
      amount: 3,
      kind: 'receipt',
      lineId: '0dacc599-9ab5-4a2f-9787-30b8a120c5d8',
      method: 'bank',
      occurredOn: new Date().toISOString().slice(0, 10),
      orderId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
      referenceNo: 'PURGE-' + Date.now(),
      remark: '彻底删除验收造数',
    }),
  });
  const id = created.body?.application?.id ?? null;
  console.log('CREATE', created.status, id ? 'id' : 'failed');

  const del = await api('/api/finance-applications/batch', { method: 'POST', body: JSON.stringify({ action: 'delete', ids: [id] }) });
  console.log('DELETE', del.status, JSON.stringify(del.body));
  const trashed = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc&trashed=true');
  console.log('TRASHED_HAS', has(trashed.body, id));

  await page.goto(BASE + '/#/review/trash', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);
  console.log('PURGE_BTN', await page.locator('[data-testid="trash-row-purge"]').count());
  await page.locator('[data-testid="trash-row-purge"]').first().click();
  await page.waitForTimeout(400);
  console.log('PURGE_MODAL', await page.locator('[data-testid="trash-purge-modal"]').count());
  await page.getByTestId('trash-confirm-purge').click();
  await page.waitForTimeout(3000);

  const after = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc&trashed=true');
  console.log('TRASHED_HAS_AFTER_PURGE', has(after.body, id));
  const active = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc');
  console.log('ACTIVE_HAS_AFTER_PURGE', has(active.body, id));
} catch (error) {
  console.log('ERROR', error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
}
