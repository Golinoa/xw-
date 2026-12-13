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
const flat = (s) => String(s ?? '').replaceAll(/\s+/g, ' ').trim();
const count = (sel) => page.locator(sel).count();
const text = async (sel) => flat(await page.locator(sel).first().innerText().catch(() => 'NONE'));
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

const idsIn = (list) => (list?.items ?? []).map((row) => row.id);
let appId = null;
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
      amount: 1,
      kind: 'receipt',
      lineId: '0dacc599-9ab5-4a2f-9787-30b8a120c5d8',
      method: 'bank',
      occurredOn: new Date().toISOString().slice(0, 10),
      orderId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
      referenceNo: 'TRASH-' + Date.now(),
      remark: '回收站验收造数',
    }),
  });
  appId = created.body?.application?.id ?? null;
  console.log('CREATE', created.status, appId ? 'id' : JSON.stringify(created.body).slice(0, 200));

  const before = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc');
  console.log('LIST_ACTIVE_HAS', idsIn(before.body).includes(appId));

  const del = await api('/api/finance-applications/batch', {
    method: 'POST',
    body: JSON.stringify({ action: 'delete', ids: [appId] }),
  });
  console.log('DELETE', del.status, JSON.stringify(del.body));

  const afterActive = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc');
  console.log('ACTIVE_AFTER_DELETE_HAS', idsIn(afterActive.body).includes(appId));
  const trashed = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc&trashed=true');
  console.log('TRASHED_HAS', idsIn(trashed.body).includes(appId));

  // 页面侧：审核工作台有勾选与批量删除、回收站有这一行
  await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);
  console.log('REVIEW_CHECKBOXES', await count('[data-testid="review-row-check"]'));
  console.log('REVIEW_TRASH_LINK', await count('[data-testid="review-trash-link"]'));
  await page.goto(BASE + '/#/review/trash', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);
  console.log('TRASH_ROWS', await count('[data-testid="trash-row"]'));
  console.log('TRASH_EMPTY', await count('[data-testid="trash-empty"]'));
  console.log('TRASH_FIRST_RESTORE', await count('[data-testid="trash-row-restore"]'));
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/prod-trash.png', fullPage: false });

  const restored = await api('/api/finance-applications/batch', {
    method: 'POST',
    body: JSON.stringify({ action: 'restore', ids: [appId] }),
  });
  console.log('RESTORE', restored.status, JSON.stringify(restored.body));
  const afterRestore = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc');
  console.log('ACTIVE_AFTER_RESTORE_HAS', idsIn(afterRestore.body).includes(appId));

  // 清场：撤回待审记录，别给生产待办留垃圾
  const row = (await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc')).body?.items?.find(
    (item) => item.id === appId,
  );
  if (row?.status === 'pending') {
    const withdrawn = await api('/api/finance-applications/' + appId + '/withdraw', {
      method: 'POST',
      body: JSON.stringify({ reason: '回收站验收清场', version: row.version }),
    });
    console.log('WITHDRAW', withdrawn.status);
  }
} catch (error) {
  console.log('ERROR', error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
}
