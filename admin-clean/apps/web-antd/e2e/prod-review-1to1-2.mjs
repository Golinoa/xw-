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
const text = async (sel) => flat(await page.locator(sel).first().innerText().catch(() => 'NONE'));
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

let originalFlow = null;
let appId = null;
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  console.log('AUTH', auth ? 'captured' : 'missing');

  const flow = await api('/api/approvals/flow');
  originalFlow = flow.body;
  const patched = await api('/api/approvals/flow', {
    method: 'PATCH',
    body: JSON.stringify({ ...originalFlow, allowSelfApproval: true }),
  });
  console.log('FLOW_PATCH', patched.status, 'allowSelfApproval=', patched.body?.allowSelfApproval);

  const created = await api('/api/finance-applications', {
    method: 'POST',
    body: JSON.stringify({
      amount: 1,
      kind: 'receipt',
      lineId: '0dacc599-9ab5-4a2f-9787-30b8a120c5d8',
      method: 'bank',
      occurredOn: new Date().toISOString().slice(0, 10),
      orderId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
      referenceNo: 'P0-1TO1-' + Date.now(),
      remark: 'P0 1:1 验收造数',
    }),
  });
  appId = created.body?.application?.id ?? null;
  console.log('CREATE_APP', created.status, appId ? appId.slice(0, 8) : JSON.stringify(created.body).slice(0, 160));

  await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(4000);

  console.log('KPI_CARDS', await count('.rv-kpi'));
  console.log('KPI_TODO_ACTIVE', await page.getByTestId('review-kpi-todo').getAttribute('aria-selected'));
  console.log('KPI_LABELS', flat((await page.locator('.rv-kpi-title').allInnerTexts()).join('|')));
  console.log('FILTER_SELECTS', await count('.rv-filter-bar .ant-select'));
  console.log('FILTER_RESET', await count('.rv-btn-reset'));
  console.log('SUPPLIER_PLACEHOLDER', flat((await page.locator('.rv-filter-bar .ant-select').nth(1).innerText().catch(() => 'NONE'))));
  console.log('SECTION_COUNT', await text('[data-testid=review-section-count]'));
  console.log('ORDER_CARDS', await count('[data-testid=review-order-card]'));
  console.log('ORDER_NO', await text('[data-testid=review-order-card] .rv-order-no'));
  console.log('ORDER_BADGE', await text('[data-testid=review-order-card] .rv-order-status'));
  console.log('STATUS_PILL', await text('[data-testid=review-order-card] .rv-status-pill'));
  console.log('REVIEW_BTN', await count('[data-testid=review-row-review]'));
  console.log('GUIDE_SECTION', await count('[data-testid=review-guide-section]'));
  console.log('GUIDE_EMPTY', await text('[data-testid=review-guide-section] .rv-guide-empty'));

  const card = page.locator('[data-testid=review-order-card]').filter({ hasText: 'P0 1:1 验收造数' }).first();
  const target = (await card.count()) ? card : page.locator('[data-testid=review-order-card]').first();
  await target.locator('[data-testid=review-row-review]').first().click();
  await page.waitForTimeout(700);
  console.log('APPROVE_MODAL', await count('[data-testid=review-approve-modal]'));
  console.log('APPROVE_TEXT', await text('[data-testid=review-approve-modal]'));
  await page.getByTestId('review-confirm-approve').click();
  await page.waitForTimeout(3000);
  console.log('PILL_AFTER_L1', await text('[data-testid=review-order-card] .rv-status-pill'));

  const rejectBtn = target.locator('button[aria-label="驳回"]').first();
  console.log('REJECT_ICON', await rejectBtn.count());
  if (await rejectBtn.count()) {
    await rejectBtn.click();
    await page.waitForTimeout(700);
    console.log('REASON_MODAL', await count('[data-testid=review-reason-modal]'));
    await page.getByTestId('review-confirm-reason').click();
    await page.waitForTimeout(500);
    console.log('REASON_REQUIRED', await text('[data-testid=review-action-error]'));
    await page.getByTestId('review-reason-modal').getByRole('textbox').fill('P0 1:1 验收：驳回链路验证');
    await page.getByTestId('review-confirm-reason').click();
    await page.waitForTimeout(3000);
    console.log('PILL_AFTER_REJECT', await text('[data-testid=review-order-card] .rv-status-pill'));
  }

  await page.screenshot({
    path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/prod-review-1to1-2.png',
    fullPage: true,
  });
} finally {
  // 清场：撤回待审单据 + 恢复自审开关
  if (appId) {
    const detail = await api('/api/finance-applications/' + appId).catch(() => null);
    const version = detail?.body?.application?.version ?? 1;
    const withdrawn = await api('/api/finance-applications/' + appId + '/withdraw', {
      method: 'POST',
      body: JSON.stringify({ reason: 'P0 1:1 验收清场', version }),
    }).catch(() => null);
    console.log('WITHDRAW', withdrawn?.status, withdrawn?.body?.code ?? '');
  }
  if (originalFlow) {
    const restored = await api('/api/approvals/flow', {
      method: 'PATCH',
      body: JSON.stringify(originalFlow),
    }).catch(() => null);
    console.log('FLOW_RESTORE', restored?.status, 'allowSelfApproval=', restored?.body?.allowSelfApproval);
  }
  const pending = await api('/api/finance-applications?page=1&pageSize=1&status=pending').catch(() => null);
  console.log('PENDING_TOTAL', pending?.body?.total);
  await browser.close();
}
