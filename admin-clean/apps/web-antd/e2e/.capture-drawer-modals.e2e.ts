import type { Page } from '@playwright/test';

import {
  completeTenantAttachmentResponseSchema,
  createTenantAttachmentResponseSchema,
  customerListResponseSchema,
  listOrderItineraryResponseSchema,
  listTenantAttachmentsResponseSchema,
  orderDetailSchema,
  orderFinanceResponseSchema,
  orderListResponseSchema,
  payableListResponseSchema,
  settlementBatchDetailResponseSchema,
  settlementCandidateListResponseSchema,
  settlementListResponseSchema,
  supplierListResponseSchema,
  touristRosterResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

const NOW = '2026-12-07T02:00:00.000Z';
const ORDER_ID = '9f1b7c2e-1a2b-4c3d-8e4f-1234567890ab';
const ORDER_NUMBER = 'OD-20261208-001';
const PAYABLE_ID = 'line-p1';
const SUPPLIER_ID = 'supplier-1';

const order = orderDetailSchema.parse({
  adultCount: 2,
  childCount: 1,
  createdAt: NOW,
  customerId: 'customer-1',
  customerName: '张伟',
  departureDate: '2026-12-08',
  id: ORDER_ID,
  orderNumber: ORDER_NUMBER,
  orderType: 'active',
  payableTotal: 4800,
  payables: [
    {
      amount: 4800,
      arrangement: null,
      availableAmount: 4800,
      confirmedAmount: 0,
      id: PAYABLE_ID,
      name: '地接',
      pendingAmount: 0,
      supplierId: SUPPLIER_ID,
      supplierName: '山水国旅',
    },
  ],
  personCount: 3,
  profit: 2700,
  receivableTotal: 7500,
  receivables: [
    {
      amount: 7500,
      availableAmount: 4500,
      confirmedAmount: 3000,
      feeCategory: null,
      id: 'line-r1',
      name: '团费',
      pendingAmount: 0,
    },
  ],
  returnDate: '2026-12-09',
  routeName: '千岛湖二日游',
  status: 'active',
  uncollectedAmount: 4500,
  unpaidAmount: 4800,
  updatedAt: NOW,
  version: 3,
});

const roster = touristRosterResponseSchema.parse({
  roster: {
    adultCount: 2,
    childCount: 1,
    declaredAdultCount: 2,
    declaredChildCount: 1,
    items: [
      { createdAt: NOW, documentNumberMasked: '3301**********1234', documentType: 'id_card', gender: 'male', id: 'tourist-1', name: '李雷', personType: 'adult', updatedAt: NOW },
      { createdAt: NOW, gender: 'female', id: 'tourist-2', name: '韩梅梅', personType: 'adult', updatedAt: NOW },
      { createdAt: NOW, gender: 'unknown', id: 'tourist-3', name: '李小明', personType: 'child', updatedAt: NOW },
    ],
    personCount: 3,
    total: 3,
  },
});

async function prep(page: Page) {
  await installAuthStub(page);

  await page.route('**/api/orders**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/tourists/import-preview')) {
      return fulfillJson(route, {
        errors: [{ line: 4, message: '证件号格式不正确' }],
        invalidRows: 1,
        rows: [
          { documentNumberMasked: '3301**********1234', documentType: 'id_card', gender: 'male', line: 2, name: '李雷', personType: 'adult' },
          { gender: 'female', line: 3, name: '韩梅梅', personType: 'adult' },
        ],
        summary: { adultCount: 2, childCount: 1, declaredAdultCount: 2, declaredChildCount: 1, personCount: 3 },
        totalRows: 3,
        validRows: 2,
      });
    }
    if (path.endsWith('/finance')) {
      return fulfillJson(
        route,
        orderFinanceResponseSchema.parse({
          finance: {
            applicablePayable: 4800,
            applicableReceivable: 4500,
            collectionProgress: 0.4,
            confirmedPayable: 0,
            confirmedReceivable: 3000,
            grossMargin: 0.36,
            netCashflow: -1800,
            orderId: ORDER_ID,
            orderNumber: ORDER_NUMBER,
            payableTotal: 4800,
            paymentProgress: 0,
            pendingPayable: 0,
            pendingReceivable: 0,
            personCount: 3,
            profit: 2700,
            receivableTotal: 7500,
            revenuePerPerson: 2500,
            status: 'active',
            uncollectedAmount: 4500,
            unpaidAmount: 4800,
          },
        }),
      );
    }
    if (path.endsWith('/tourists')) {
      return fulfillJson(route, roster);
    }
    if (path.endsWith('/itinerary')) {
      return fulfillJson(route, listOrderItineraryResponseSchema.parse({ days: [] }));
    }
    if (/\/api\/orders\/[^/]+$/.test(path)) {
      return fulfillJson(route, { order });
    }
    return fulfillJson(
      route,
      orderListResponseSchema.parse({ items: [{ ...order }], page: 1, pageSize: 15, total: 1 }),
    );
  });

  await page.route('**/api/attachments**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/complete')) {
      return fulfillJson(route, completeTenantAttachmentResponseSchema.parse({ attachmentId: '3c1e7d55-0c2b-4a67-9f10-1b2c3d4e5f60', status: 'stored' }));
    }
    if (route.request().method() === 'POST') {
      return fulfillJson(route, createTenantAttachmentResponseSchema.parse({ attachmentId: '3c1e7d55-0c2b-4a67-9f10-1b2c3d4e5f60', storagePath: 'tenant/order_invoice/a.pdf', uploadExpiresAt: '2026-12-07T03:00:00.000Z', uploadMethod: 'PUT', uploadUrl: 'https://upload.example.test/signed/x' }));
    }
    return fulfillJson(
      route,
      listTenantAttachmentsResponseSchema.parse({
        items: [{ attachmentId: '3c1e7d55-0c2b-4a67-9f10-1b2c3d4e5f60', byteSize: 2048, contentType: 'application/pdf', createdAt: NOW, fileName: 'contract-2026.pdf', status: 'stored' }],
      }),
    );
  });
  await page.route('https://upload.example.test/**', (route) => route.fulfill({ body: '', status: 200 }));

  await page.route('**/api/customers**', (route) =>
    fulfillJson(route, customerListResponseSchema.parse({ items: [], page: 1, pageSize: 100, total: 0 })),
  );
  await page.route('**/api/suppliers**', (route) =>
    fulfillJson(
      route,
      supplierListResponseSchema.parse({
        items: [{ createdAt: NOW, id: SUPPLIER_ID, isActive: true, name: '山水国旅', settlement: 'monthly', type: 'travel_agency', updatedAt: NOW }],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
  );
  await page.route('**/api/settlement-candidates**', (route) =>
    fulfillJson(
      route,
      settlementCandidateListResponseSchema.parse({
        items: [{ orderId: ORDER_ID, orderNumber: ORDER_NUMBER, orderStatus: 'active', payableAmount: 2300, payableId: PAYABLE_ID, payableName: '地接', remainingAmount: 2300, settledAmount: 0, supplierId: SUPPLIER_ID }],
      }),
    ),
  );
  await page.route('**/api/settlements**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/\/api\/settlements\/[^/]+$/.test(path)) {
      return fulfillJson(route, settlementBatchDetailResponseSchema.parse({ settlement: { createdAt: NOW, id: 'batch-1', itemCount: 1, items: [], method: 'bank', periodMonth: '2026-12', status: 'draft', supplierId: SUPPLIER_ID, supplierName: '山水国旅', totalAmount: 2300, updatedAt: NOW } }));
    }
    return fulfillJson(
      route,
      settlementListResponseSchema.parse({
        items: [{ createdAt: NOW, id: 'batch-1', itemCount: 1, method: 'bank', periodMonth: '2026-12', status: 'draft', supplierId: SUPPLIER_ID, supplierName: '山水国旅', totalAmount: 2300, updatedAt: NOW }],
        page: 1,
        pageSize: 15,
        total: 1,
      }),
    );
  });
  await page.route('**/api/payables**', (route) =>
    fulfillJson(route, payableListResponseSchema.parse({ items: [], page: 1, pageSize: 15, total: 0 })),
  );
  await page.route('**/api/tourists/import-template**', (route) =>
    fulfillJson(route, { content: 'name,personType\n', fileName: 'tourists.csv' }),
  );

  await page.goto('/auth/login');
  await signIn(page);
  await page.waitForURL('/');
  await expect(page.locator('.target-app-shell')).toBeVisible({ timeout: 20_000 });
}

test('capture orders list only', async ({ page }, testInfo) => {
  await prep(page);
  await page.goto('/orders');
  await expect(page.locator('.target-page').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1200);
  const info = await page.evaluate(() => {
    const heads = [...document.querySelectorAll('table.oms-data-table thead th')].map((th) => ({ t: th.textContent?.trim(), w: Math.round(th.getBoundingClientRect().width) }));
    return { heads, rows: document.querySelectorAll('table.oms-data-table tbody tr').length, tableW: Math.round(document.querySelector('table.oms-data-table')?.getBoundingClientRect().width ?? 0) };
  });
  console.log('CAP orders-list ' + JSON.stringify(info));
  await page.screenshot({ path: testInfo.outputPath('cap-orders-list.png'), fullPage: false });
});

test('capture drawer and modals', async ({ page }, testInfo) => {
  await prep(page);

  // 订单详情抽屉：键值表 + 应收/应付 + 游客名单。
  await page.goto('/orders');
  await page.getByRole('button', { name: ORDER_NUMBER }).first().click();
  const drawer = page.locator('.ant-drawer-content');
  await expect(drawer.getByText('订单详情').first()).toBeVisible();
  await page.waitForTimeout(1200);
  const drawerInfo = await page.evaluate(() => ({
    antTables: document.querySelectorAll('.ant-drawer-content .ant-table').length,
    omsTables: document.querySelectorAll('.ant-drawer-content table.oms-data-table').length,
    detailTables: document.querySelectorAll('.ant-drawer-content table.oms-detail-table').length,
    rows: document.querySelectorAll('.ant-drawer-content table.oms-data-table tbody tr').length,
  }));
  console.log('CAP drawer ' + JSON.stringify(drawerInfo));
  await page.screenshot({ path: testInfo.outputPath('cap-drawer.png'), fullPage: true });

  // 游客 CSV 导入弹窗：预览摘要 + 错误行 + 行预览。
  await drawer.getByRole('button', { name: 'CSV 导入' }).click();
  const importModal = page.locator('.ant-modal-content').last();
  await expect(importModal.getByText('导入游客名单')).toBeVisible();
  await importModal.locator('input[type="file"]').setInputFiles({
    buffer: Buffer.from('name,personType\n李雷,adult\n韩梅梅,adult\n'),
    mimeType: 'text/csv',
    name: 'roster.csv',
  });
  await page.waitForTimeout(1200);
  const importInfo = await page.evaluate(() => ({
    antTables: document.querySelectorAll('.ant-modal-content .ant-table').length,
    detailTables: document.querySelectorAll('.ant-modal-content table.oms-detail-table').length,
    omsTables: document.querySelectorAll('.ant-modal-content table.oms-data-table').length,
    rows: document.querySelectorAll('.ant-modal-content table.oms-data-table tbody tr').length,
  }));
  console.log('CAP import ' + JSON.stringify(importInfo));
  await page.screenshot({ path: testInfo.outputPath('cap-import.png'), fullPage: true });
  await page.keyboard.press('Escape');

  // 新建结算批次弹窗：候选表（原生 checkbox 列）+ 复核步骤。
  await page.goto('/supplier-payments/batch-settle');
  await expect(page.getByText('批量结算').first()).toBeVisible();
  await page.getByRole('button', { name: '新建批次' }).first().click();
  const modal = page.locator('.ant-modal-content').last();
  await expect(modal.getByText('第一步：选择供应商、月份与方式')).toBeVisible();
  await modal.locator('.ant-select').first().click();
  await page.locator('.ant-select-dropdown:visible').getByText('山水国旅', { exact: true }).click();
  await page.waitForTimeout(1000);
  const settleFill = await page.evaluate(() => ({
    antTables: document.querySelectorAll('.ant-modal-content .ant-table').length,
    omsTables: document.querySelectorAll('.ant-modal-content table.oms-data-table').length,
    rows: document.querySelectorAll('.ant-modal-content table.oms-data-table tbody tr').length,
  }));
  console.log('CAP settle-fill ' + JSON.stringify(settleFill));
  await page.screenshot({ path: testInfo.outputPath('cap-settle-fill.png'), fullPage: true });

  await modal.getByRole('row', { name: /OD-20261208-001/ }).getByRole('checkbox').check();
  await modal.getByRole('button', { name: '第二步：复核明细与合计' }).first().click();
  await page.waitForTimeout(900);
  console.log('CAP settle-review ' + JSON.stringify(await page.evaluate(() => ({
    antTables: document.querySelectorAll('.ant-modal-content .ant-table').length,
    omsTables: document.querySelectorAll('.ant-modal-content table.oms-data-table').length,
    rows: document.querySelectorAll('.ant-modal-content table.oms-data-table tbody tr').length,
  }))));
  await page.screenshot({ path: testInfo.outputPath('cap-settle-review.png'), fullPage: true });
});