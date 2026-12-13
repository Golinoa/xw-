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
const count = (sel) => page.locator(sel).count();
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
      amount: 2,
      kind: 'receipt',
      lineId: '0dacc599-9ab5-4a2f-9787-30b8a120c5d8',
      method: 'wechat',
      occurredOn: new Date().toISOString().slice(0, 10),
      orderId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
      referenceNo: 'TRASHUI-' + Date.now(),
      remark: '回收站 UI 验收造数',
    }),
  });
  appId = created.body?.application?.id ?? null;
  console.log('CREATE', created.status, appId ? 'id' : 'failed');

  await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);
  const checks = await count('[data-testid="review-row-check"]');
  console.log('REVIEW_CHECKBOXES', checks);
  await page.locator('[data-testid="review-row-check"]').first().check();
  await page.waitForTimeout(500);
  console.log('BATCH_BAR', await count('[data-testid="review-batch-bar"]'));
  console.log('BATCH_COUNT_TEXT', (await page.locator('.rv-batch-count').first().innerText().catch(() => '')).trim());
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/prod-trash-batchbar.png' });

  await page.getByTestId('review-batch-delete').click();
  await page.waitForTimeout(400);
  console.log('TRASH_MODAL', await count('[data-testid="review-trash-modal"]'));
  console.log('TRASH_MODAL_TEXT', (await page.locator('[data-testid="review-trash-info"]').first().innerText().catch(() => '')).trim());
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/prod-trash-modal.png' });

  await page.getByTestId('review-confirm-trash').click();
  await page.waitForTimeout(3500);
  console.log('BATCH_BAR_AFTER', await count('[data-testid="review-batch-bar"]'));
  const active = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc');
  console.log('ACTIVE_HAS_AFTER_UI_DELETE', (active.body?.items ?? []).some((item) => item.id === appId));

  await page.goto(BASE + '/#/review/trash', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);
  console.log('TRASH_ROWS', await count('[data-testid="trash-row"]'));
  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/prod-trash-page.png' });

  // UI 恢复
  await page.locator('[data-testid="trash-row-restore"]').first().click();
  await page.waitForTimeout(3000);
  console.log('TRASH_ROWS_AFTER_RESTORE', await count('[data-testid="trash-row"]'));
  const back = await api('/api/finance-applications?page=1&pageSize=100&sort=createdAt&order=desc');
  const row = (back.body?.items ?? []).find((item) => item.id === appId);
  console.log('ACTIVE_HAS_AFTER_UI_RESTORE', Boolean(row));
  if (row?.status === 'pending') {
    const withdrawn = await api('/api/finance-applications/' + appId + '/withdraw', {
      method: 'POST',
      body: JSON.stringify({ reason: '回收站 UI 验收清场', version: row.version }),
    });
    console.log('WITHDRAW', withdrawn.status);
  }
} catch (error) {
  console.log('ERROR', error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
}
