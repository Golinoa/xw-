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

let originalFlow = null;
let appId = null;
let version = 1;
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
  console.log('FLOW_PATCH', patched.status);

  const created = await api('/api/finance-applications', {
    method: 'POST',
    body: JSON.stringify({
      amount: 1,
      kind: 'receipt',
      lineId: '0dacc599-9ab5-4a2f-9787-30b8a120c5d8',
      method: 'bank',
      occurredOn: new Date().toISOString().slice(0, 10),
      orderId: '1da5bafc-aba1-4856-9dc6-682ef0e190ff',
      referenceNo: 'P042-' + Date.now(),
      remark: 'P0 0.1.42 验收造数',
    }),
  });
  appId = created.body?.application?.id ?? null;
  version = created.body?.application?.version ?? 1;
  console.log('CREATE_APP', created.status, appId ? appId.slice(0, 8) : JSON.stringify(created.body).slice(0, 200));

  const rejected = await api('/api/finance-applications/' + appId, {
    method: 'PATCH',
    body: JSON.stringify({ action: 'reject', opinion: '金额与流水不一致', version }),
  });
  version = rejected.body?.application?.version ?? version + 1;
  console.log('REJECT', rejected.status, rejected.body?.application?.status);

  await page.goto(BASE + '/#/finance/applications', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);
  await page.getByTestId('review-kpi-rejected').click();
  await page.waitForTimeout(3000);

  const rows = page.locator('.rv-sub-table tbody tr');
  console.log('REJECTED_ROWS', await rows.count());
  const submitter = flat(await rows.first().locator('td').nth(7).innerText().catch(() => 'NONE'));
  console.log('SUBMITTER_CELL', submitter);
  console.log('SUBMITTER_IS_REAL', submitter !== '其他成员' && submitter !== '—' && submitter.length > 0);

  console.log('VIEW_BTNS', await page.getByTestId('review-row-view').count());
  await page.getByTestId('review-row-view').first().click();
  await page.waitForTimeout(2500);
  console.log('DRAWER', await count('[data-testid="review-detail-drawer"]'));
  const drawerText = flat(await page.getByTestId('review-detail-drawer').innerText().catch(() => 'NONE'));
  console.log('DRAWER_SECTIONS', ['审核进度', '关联订单及项目', '款项资料', '凭证与附件'].map((k) => k + '=' + (drawerText.includes(k) ? 1 : 0)).join(' '));
  console.log('DRAWER_TIMELINE', flat((await page.locator('.rv-timeline').allInnerTexts()).join('|')).slice(0, 160));
  console.log('DRAWER_REJECT_REASON', await text('[data-testid="review-detail-reject-reason"]'));

  await page.getByTestId('review-detail-reply').fill('已补齐银行流水号，请复核');
  await page.getByTestId('review-detail-resubmit').click();
  await page.waitForTimeout(3500);
  const detail = await api('/api/finance-applications/' + appId);
  console.log('AFTER_RESUBMIT_STATUS', detail.body?.application?.status, 'version=', detail.body?.application?.version);
  console.log('ACTIONS_AFTER', flat((detail.body?.actions ?? []).map((a) => a.action).join('|')));

  await page.screenshot({ path: 'D:/Coding/UdoneOMS/.wrangler-tmp-clean/capture/prod-042-drawer.png', fullPage: false });
} catch (error) {
  console.log('ERROR', String(error).slice(0, 300));
} finally {
  try {
    if (appId) {
      const cur = await api('/api/finance-applications/' + appId);
      const st = cur.body?.application?.status;
      const v = cur.body?.application?.version;
      if (st === 'pending') {
        const w = await api('/api/finance-applications/' + appId + '/withdraw', {
          method: 'POST',
          body: JSON.stringify({ reason: '验收清场', version: v }),
        });
        console.log('CLEANUP_WITHDRAW', w.status);
      }
    }
    if (originalFlow) {
      const restored = await api('/api/approvals/flow', {
        method: 'PATCH',
        body: JSON.stringify({ ...originalFlow, allowSelfApproval: false }),
      });
      console.log('FLOW_RESTORE', restored.status);
    }
  } catch (error) {
    console.log('CLEANUP_ERROR', String(error).slice(0, 160));
  }
  await browser.close();
}
