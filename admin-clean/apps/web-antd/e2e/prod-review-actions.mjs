import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const OUT = 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture';
const ORG = '7c448f21-b953-4060-9f56-a7b6bceeffb0';
const browser = await chromium.launch({ headless: true, channel: 'chrome', proxy: { bypass: '127.0.0.1,localhost', server: 'http://127.0.0.1:7897' } });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
let auth = '';
page.on('request', (r) => {
  if (!auth && r.url().includes('/api/')) { const h = r.headers(); if (h.authorization) auth = h.authorization; }
});
const flat = (s) => String(s ?? '').replaceAll(/\s+/g, ' ').trim();
const rows = () => page.locator('[data-testid=review-order-card] tbody tr');
const firstRow = () => rows().first();
const flowDump = async (tag) => {
  console.log(tag + '_FLOWC', await page.locator('.rv-flow-current').count(), 'DONE', await page.locator('.rv-flow-done').count(), 'PENDING', await page.locator('.rv-flow-pending').count(), 'STOPPED', await page.locator('.rv-flow-stopped').count());
  console.log(tag + '_STATUS', flat(await page.locator('.rv-order-hdr .badge-status').first().innerText().catch(() => 'NONE')));
  console.log(tag + '_TABS', flat((await page.locator('.rv-tab').allInnerTexts()).join('|')));
  console.log(tag + '_ROWS', await rows().count());
};
const api = (path, init = {}) => page.evaluate(async ({ path, init, ORG, auth }) => {
  const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', Authorization: auth, 'X-Organization-ID': ORG, ...(init.headers ?? {}) } });
  return { status: res.status, body: await res.json().catch(() => null) };
}, { path, init, ORG, auth });
const createApp = () => api('/api/finance-applications', { method: 'POST', body: JSON.stringify({ amount: 1, kind: 'receipt', lineId: '0dacc599-9ab5-4a2f-9787-30b8a120c5d8', method: 'wechat', occurredOn: new Date().toISOString().slice(0, 10), orderId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff', referenceNo: 'PROD-VERIFY-' + Date.now(), remark: 'P0 验收造数' }) });
const gotoList = async () => { await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60000 }); await page.locator('.rv-tab-todo').click(); await page.waitForTimeout(4000); };
let originalFlow = null;
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  console.log('AUTH', auth ? 'captured' : 'missing');

  const flow = await api('/api/approvals/flow');
  originalFlow = flow.body;
  const patched = await api('/api/approvals/flow', { method: 'PATCH', body: JSON.stringify({ ...originalFlow, allowSelfApproval: true }) });
  console.log('FLOW_PATCH', patched.status, 'allowSelfApproval=', patched.body?.allowSelfApproval);

  const created = await createApp();
  console.log('CREATE_APP', created.status, created.body?.application?.id?.slice(0, 8) ?? JSON.stringify(created.body).slice(0, 120));

  await gotoList();
  await flowDump('T0');
  console.log('T0_BTNS approve', await firstRow().locator('.rv-btn-approve').count(), 'reject', await firstRow().locator('.rv-btn-reject').count());

  await firstRow().locator('.rv-btn-approve').click();
  await page.waitForTimeout(900);
  console.log('APPROVE_TITLE', flat(await page.locator('[data-testid=review-approve-modal] h6').innerText()));
  console.log('APPROVE_INFO', flat(await page.locator('[data-testid=review-approve-info]').innerText()));
  console.log('APPROVE_TIP', flat(await page.locator('[data-testid=review-approve-modal] .tx-xxs').innerText()));
  console.log('APPROVE_NOTE_INPUT', await page.locator('[data-testid=review-approve-modal] textarea').count());
  await page.screenshot({ path: OUT + '/prod-review-approve-modal.png' });
  await page.locator('[data-testid=review-confirm-approve]').click();
  await page.waitForTimeout(5000);
  console.log('STEP1_ERR', flat(await page.locator('[data-testid=review-action-error]').innerText().catch(() => 'NONE')));
  await flowDump('T1');
  await page.screenshot({ path: OUT + '/prod-review-step2.png' });

  if ((await firstRow().locator('.rv-btn-approve').count()) > 0) {
    await firstRow().locator('.rv-btn-approve').click();
    await page.waitForTimeout(800);
    await page.locator('[data-testid=review-confirm-approve]').click();
    await page.waitForTimeout(5000);
    console.log('STEP2_ERR', flat(await page.locator('[data-testid=review-action-error]').innerText().catch(() => 'NONE')));
    await flowDump('T2');
    await page.screenshot({ path: OUT + '/prod-review-approved.png' });
  }

  await page.locator('.rv-tab-done').click();
  await page.waitForTimeout(4000);
  await flowDump('T3_DONE_TAB');
  console.log('DONE_BTNS confirm', await page.locator('[data-testid=review-order-card] tbody tr .rv-btn-confirm').count());
  await page.screenshot({ path: OUT + '/prod-review-done-tab.png' });

  if ((await page.locator('[data-testid=review-order-card] tbody tr .rv-btn-confirm').count()) > 0) {
    await page.locator('[data-testid=review-order-card] tbody tr .rv-btn-confirm').first().click();
    await page.waitForTimeout(900);
    console.log('UNDO_TITLE', flat(await page.locator('[data-testid=review-reason-modal] h6').innerText()));
    console.log('UNDO_INFO', flat(await page.locator('[data-testid=review-reason-info]').innerText()));
    await page.locator('[data-testid=review-reason-modal] textarea').fill('验收撤销终审');
    await page.screenshot({ path: OUT + '/prod-review-undo-modal.png' });
    await page.locator('[data-testid=review-confirm-reason]').click();
    await page.waitForTimeout(5000);
    console.log('UNDO_ERR', flat(await page.locator('[data-testid=review-action-error]').innerText().catch(() => 'NONE')));
    await flowDump('T4_UNDONE');
  }

  const created2 = await createApp();
  console.log('CREATE_APP2', created2.status, created2.body?.application?.id?.slice(0, 8) ?? '');
  await gotoList();
  await flowDump('T5_BEFORE_REJECT');
  await firstRow().locator('.rv-btn-reject').click();
  await page.waitForTimeout(900);
  console.log('REJECT_INFO', flat(await page.locator('[data-testid=review-reason-info]').innerText()));
  console.log('REJECT_LABEL', flat(await page.locator('[data-testid=review-reason-modal] label').innerText()));
  await page.locator('[data-testid=review-confirm-reason]').click();
  await page.waitForTimeout(800);
  console.log('REJECT_EMPTY_ERR', flat(await page.locator('[data-testid=review-action-error]').innerText().catch(() => 'NONE')));
  await page.locator('[data-testid=review-reason-modal] textarea').fill('验收入账不一致，驳回（P0 验收造数）');
  await page.screenshot({ path: OUT + '/prod-review-reject-modal.png' });
  await page.locator('[data-testid=review-confirm-reason]').click();
  await page.waitForTimeout(5000);
  console.log('REJECT_ERR', flat(await page.locator('[data-testid=review-action-error]').innerText().catch(() => 'NONE')));
  await page.locator('.rv-tab-rejected').click();
  await page.waitForTimeout(4000);
  await flowDump('T6_REJECTED_TAB');
  await page.screenshot({ path: OUT + '/prod-review-rejected.png' });

  await page.locator('[data-testid=review-order-card] tbody tr .rv-btn-view').first().click();
  await page.waitForTimeout(5000);
  console.log('VIEW_URL', page.url().split('#')[1] ?? '');
  console.log('VIEW_DRAWER', await page.locator('.ant-drawer-content').count());
  console.log('VIEW_DRAWER_TEXT', flat(await page.locator('.ant-drawer-content').first().innerText().catch(() => 'NONE')).slice(0, 120));
  await page.screenshot({ path: OUT + '/prod-review-view-order.png' });

  await gotoList();
  for (let round = 0; round < 5; round += 1) {
    const w = firstRow().locator('.rv-btn-withdraw, .rv-btn-confirm').first();
    if ((await firstRow().locator('.rv-btn-reject').count()) === 0 && (await firstRow().locator('.rv-btn-withdraw').count()) === 0) break;
    if ((await firstRow().locator('.rv-btn-reject').count()) > 0) {
      await firstRow().locator('.rv-btn-reject').click();
      await page.waitForTimeout(700);
      await page.locator('[data-testid=review-reason-modal] textarea').fill('验收清场驳回');
      await page.locator('[data-testid=review-confirm-reason]').click();
    } else {
      await firstRow().locator('.rv-btn-withdraw').click();
      await page.waitForTimeout(700);
      await page.locator('[data-testid=review-reason-modal] textarea').fill('验收清场撤回');
      await page.locator('[data-testid=review-confirm-reason]').click();
    }
    await page.waitForTimeout(4500);
    console.log('CLEANUP_ROUND', round, 'ROWS', await rows().count());
  }
  const pending = await api('/api/finance-applications?status=pending&page=1&pageSize=5');
  console.log('PENDING_LEFT', pending.status, JSON.stringify(pending.body).slice(0, 100));
} catch (error) {
  console.log('ERROR', String(error).slice(0, 700));
} finally {
  if (originalFlow) {
    const restored = await api('/api/approvals/flow', { method: 'PATCH', body: JSON.stringify(originalFlow) }).catch(() => ({ status: 'ERR' }));
    console.log('FLOW_RESTORED', restored.status, 'allowSelfApproval=', restored.body?.allowSelfApproval);
  }
  await browser.close();
}
