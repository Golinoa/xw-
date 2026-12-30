import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ORDER_DATE_TYPE_OPTIONS,
  ORDER_LIST_COLUMNS,
  ORDER_PAGE_SIZES,
  ORDER_TAB_KEYS,
  ORDER_TAB_LABEL_KEYS,
  orderListQuery,
} from './order-list-view';

/**
 * 复刻验收的静态一半（1:1 检查里能离线证的那几条）：
 * 区块顺序与容器结构、筛选与查询串、表头列与顺序、文案键在两种语言里都存在。
 *
 * 这里读的是页面源文件本身，所以它随页面一起改；它不做运行时渲染，
 * 「按钮真能点」「五态齐全」由 vitest 组件用例和手测负责，见 udone/Docs/replica/parity-wave/orders.md。
 */

/** 用例从 apps/web-antd 目录跑（包内约定），所以按 cwd 拼绝对路径最稳。 */
const WEB_ROOT = process.cwd();

function readSource(relative: string): string {
  return readFileSync(resolve(WEB_ROOT, relative), 'utf8');
}

function readLocale(
  locale: 'en-US' | 'zh-CN',
  file: string,
): Record<string, unknown> {
  const path = resolve(WEB_ROOT, 'src/locales/langs', locale, file + '.json');
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function lookup(source: Record<string, unknown>, key: string): unknown {
  let current: unknown = source;
  // locale 文件本身就是命名空间根（业务键形如 business-orders.list.colCustomer），先剥掉前缀。
  const parts = key.startsWith('business-orders.')
    ? key.slice('business-orders.'.length).split('.')
    : key.split('.');
  for (const part of parts) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** 源码断言里比对多行表达式时用：把连续空白折叠成一个空格。 */
function compact(source: string): string {
  return source.replaceAll(/\s+/g, ' ');
}

function expectI18nKey(key: string) {
  expect(lookup(zhOrders, key), `zh-CN 缺少 ${key}`).toBeTypeOf('string');
  expect(lookup(enOrders, key), `en-US 缺少 ${key}`).toBeTypeOf('string');
}

const zhOrders = readLocale('zh-CN', 'business-orders');
const enOrders = readLocale('en-US', 'business-orders');

const listSource = readSource('src/views/trade/order/index.vue');
const createSource = readSource('src/views/orders/create/index.vue');
const drawerSource = readSource(
  'src/views/trade/order/order-detail-drawer.vue',
);

/** 在源文件里按出现顺序找锚点：断言顺序，而不只是「存在」。 */
function expectOrdered(source: string, anchors: readonly string[]) {
  let cursor = -1;
  for (const anchor of anchors) {
    const index = source.indexOf(anchor, cursor + 1);
    expect(index, `锚点缺失或顺序不对：${anchor}`).toBeGreaterThan(cursor);
    cursor = index;
  }
}

describe('订单列表页结构与目标站一致', () => {
  it('页面标题统一为「订单中心」，不再按散拼/定制区分', () => {
    expect(listSource).toContain("$t('shell.menu.orders')");
    const zhShell = JSON.parse(
      readFileSync(
        resolve(WEB_ROOT, 'src/locales/langs/zh-CN/shell.json'),
        'utf8',
      ),
    ) as { menu: { orders: string } };
    const enShell = JSON.parse(
      readFileSync(
        resolve(WEB_ROOT, 'src/locales/langs/en-US/shell.json'),
        'utf8',
      ),
    ) as { menu: { orders: string } };
    expect(zhShell.menu.orders).toBe('订单中心');
    expect(enShell.menu.orders).toBe('Order Center');
  });

  it('列权限走岗位过滤，销售端不渲染成本利润列与付款进度', () => {
    expect(listSource).toContain('orderListColumnsForRole');
    expect(listSource).toContain('v-for="column in visibleColumns"');
    expect(listSource).toContain('v-if="showFinancials"');
    expect(listSource).toContain('v-if="showPaymentProgress"');
    expect(listSource).toContain('business-orders.list.colCollectionProgress');
  });

  it('页签顺序：全部/预订单/进行中/已锁团/已取消/待锁团', () => {
    expect([...ORDER_TAB_KEYS]).toEqual([
      'all',
      'booking',
      'active',
      'completed',
      'cancelled',
      'to_lock',
    ]);
    // 页签是 v-for 渲染的，源文件里只有键表引用，没有逐个字面量。
    expect(listSource).toContain('v-for="tab in ORDER_TAB_KEYS"');
    expect(listSource).toContain('$t(ORDER_TAB_LABEL_KEYS[tab])');
    expect(listSource).toMatch(/orders-tab-\$\{\s*tab\s*\}/);
    for (const labelKey of Object.values(ORDER_TAB_LABEL_KEYS)) {
      expectI18nKey(labelKey);
    }
  });

  it('工具条顺序：列表/日历 → 回收站 → 导出 → 汇总 → 新建', () => {
    expectOrdered(listSource, [
      'business-orders.list.viewList',
      'business-orders.list.viewCalendar',
      'business-orders.list.recycleBin',
      'business-orders.list.export',
      'business-orders.list.summary',
      'to="/orders/create"',
    ]);
  });

  it('17 列表头齐全且顺序锁定', () => {
    expect(ORDER_LIST_COLUMNS.map((column) => column.key)).toEqual([
      'select',
      'orderNumber',
      'customer',
      'customerSource',
      'product',
      'departureDate',
      'supplier',
      'receivableTotal',
      'uncollectedAmount',
      'payableTotal',
      'unpaidAmount',
      'profit',
      'progress',
      'status',
      'creator',
      'times',
      'action',
    ]);
    for (const column of ORDER_LIST_COLUMNS) {
      if (column.labelKey === '') continue;
      expectI18nKey(column.labelKey);
    }
  });

  it('筛选项都进查询串，空值不进', () => {
    expect([...ORDER_DATE_TYPE_OPTIONS]).toEqual([
      'departure_date',
      'created_at',
      'return_date',
      'updated_at',
    ]);
    const blank = {
      keyword: '',
      order: 'desc',
      page: 1,
      pageSize: 15,
      reconciled: '',
      sort: 'createdAt',
      tab: 'all',
    } as unknown as Parameters<typeof orderListQuery>[0];
    expect(
      Object.values(orderListQuery(blank, '2026-05-20')).every(
        (v) => v !== '' && v !== undefined,
      ),
    ).toBe(true);

    const filtered = orderListQuery(
      {
        ...blank,
        creatorId: 'u1',
        keyword: '  YN-0501 ',
        orderType: 'booking',
        regionId: 'r1',
        supplierId: 's1',
      },
      '2026-05-20',
    );
    expect(filtered).toMatchObject({
      creatorId: 'u1',
      keyword: 'YN-0501',
      orderType: 'booking',
      regionId: 'r1',
      supplierId: 's1',
    });
    expect(filtered.dateType).toBeUndefined();

    const locked = orderListQuery(
      {
        ...blank,
        dateType: 'created_at',
        dateFrom: '2026-05-01',
        tab: 'to_lock',
      },
      '2026-05-20',
    );
    expect(locked).toMatchObject({
      dateFrom: '2026-05-20',
      dateType: 'departure_date',
      status: 'active',
    });

    const ranged = orderListQuery(
      {
        ...blank,
        dateFrom: '2026-05-01',
        dateTo: '2026-05-31',
        dateType: 'return_date',
      },
      '2026-05-20',
    );
    expect(ranged).toMatchObject({
      dateFrom: '2026-05-01',
      dateTo: '2026-05-31',
      dateType: 'return_date',
    });
  });

  it('分页给到目标站的 10/13/15/20/30/50/100', () => {
    expect([...ORDER_PAGE_SIZES]).toEqual([10, 13, 15, 20, 30, 50, 100]);
  });

  it('空态与「创建第一个订单」入口在位', () => {
    expectOrdered(listSource, [
      'business-orders.list.empty',
      'business-orders.list.createFirst',
    ]);
    expect(listSource).toContain('data-testid="orders-empty"');
    expect(listSource).toContain('/orders/create');
  });

  it('日历视图与汇总卡也在页上（目标站的两个视图入口）', () => {
    expect(listSource).toContain('data-testid="orders-calendar"');
    expect(listSource).toContain('business-orders.list.summaryTitle');
  });
});

describe('新建订单页结构与目标站一致', () => {
  it('区块顺序：下单类型 → 客户 → 线路与团期 → 基础应收 → 基础应付 → 合同附件 → 摘要', () => {
    expectOrdered(createSource, [
      '订单阶段</span>',
      '客户与联系人</span>',
      '线路与团期</span>',
      '基础应收费用',
      '基础应付成本<span',
      'contract-attachment-card',
      'summary-card',
    ]);
  });

  it('下单类型是双卡而不是 radio', () => {
    expect(createSource).toContain(':data-testid="`ot-card-${option.value}`"');
    expect(createSource).not.toContain('stage-radio');
    expect(createSource).toContain('role="radio"');
  });

  it('线路区块有地区、选线路、快捷加线路、预定日期', () => {
    for (const testId of [
      'create-region-select',
      'pick-route-button',
      'quick-route-button',
    ]) {
      expect(createSource, testId).toContain(testId);
    }
    expect(createSource).toContain('预定日期');
    expect(createSource).toContain(
      '展示字段：createOrderRequest 无 bookingDate',
    );
  });

  it('基础应付有快捷加供应商', () => {
    expect(createSource).toContain('quick-supplier-button');
  });

  it('基础应付不再标记必填，按岗位对销售隐藏；基础应收对销售必填', () => {
    expect(createSource).not.toContain('*必填');
    expect(createSource).toContain('v-if="showPayables"');
    expect(createSource).toContain('receivable-required-mark');
    expect(createSource).toContain('receivable-required-error');
  });

  it('?business_type=local_tour 有可见提示', () => {
    expect(createSource).toContain(
      "route.query.business_type === 'local_tour'",
    );
    expect(createSource).toContain('local-tour-banner');
  });

  it('合同附件如实说明缺口，不放假的上传按钮', () => {
    expect(createSource).toContain('contract-attachment-card');
    expect(createSource).not.toContain('contract-upload-input');
  });

  it('摘要口径：基础/其他/合计 + 利润率占位', () => {
    expectOrdered(createSource, [
      '<span>基础团款</span>',
      '<span>其他应收</span>',
      '<span>应收合计</span>',
      '<span>成本应付</span>',
      '<span>其他应付</span>',
      '<span>应付合计</span>',
      '<dt>预计利润</dt>',
      '<dt>利润率</dt>',
    ]);
    expect(createSource).toContain('保存后可申请收付款');
  });
});

describe('订单详情抽屉四表与目标站一致', () => {
  it('区块顺序：基本信息 → 应收 → 应付 → 操作日志 → 游客名单', () => {
    expectOrdered(drawerSource, [
      'detail-basic-info',
      'detail-receivables',
      'detail-payables',
      'detail-logs',
      'detail-tourists',
    ]);
  });

  it('应收表列：# / 应收项目 / 金额 / 备注', () => {
    expectOrdered(drawerSource, [
      'business-orders.detail.colIndex',
      'business-orders.detail.colReceivableItem',
      'shell.orders.colAmount',
      'shell.orders.colRemark',
    ]);
  });

  it('应付表列：# / 应付项目 / 金额 / 备注', () => {
    expectOrdered(drawerSource, [
      'business-orders.detail.colPayableItem',
      'shell.orders.colAmount',
      'shell.orders.colRemark',
    ]);
  });

  it('操作日志列：时间 / 操作人 / 操作 / 详情', () => {
    expectOrdered(drawerSource, [
      'business-orders.detail.colLogTime',
      'business-orders.detail.colLogActor',
      'business-orders.detail.colLogAction',
      'business-orders.detail.colLogDetail',
    ]);
  });

  it('小节标题带合计金额', () => {
    // 断言的是「哪个标题绑了哪个合计」，不是源码排版：格式化工具会拆行、加尾逗号，
    // 按字面匹配整句的断言会因为排版改动而假红。
    const source = compact(drawerSource);
    expect(source).toMatch(
      /\$t\('business-orders\.detail\.receivableTitle', \{ amount: formatMoney\(receivableTotal\.value\),? \}\)/,
    );
    expect(source).toMatch(
      /\$t\('business-orders\.detail\.payableTitle', \{ amount: formatMoney\(payableTotal\.value\),? \}\)/,
    );
  });

  it('动作区覆盖：修改 / 申请收款 / 申请付款 / 状态迁移 / 下载模板 / 返回列表', () => {
    for (const testId of [
      'detail-edit-button',
      'detail-apply-receipt',
      'detail-apply-payment',
      'detail-download-template',
    ]) {
      expect(drawerSource, testId).toContain(testId);
    }
    expect(drawerSource).toContain('detail-action-${action}');
    expect(drawerSource).toContain('business-orders.detail.backToList');
  });

  it('操作日志是真表格：服务端按 entityId 收窄，空态不编造内容', () => {
    expect(drawerSource).toContain("call('listAuditEvents'");
    // 收窄必须发给服务端：客户端 filter 在组织日志超过一页时会静默漏行。
    expect(drawerSource).toContain('entityId: orderId');
    expect(drawerSource).toContain('orderLogActionLabel(row.action, $t)');
    expect(drawerSource).toContain('ORDER_LOG_EMPTY_KEY');
    // 抽屉里不再交代「接口缺口」：缺口已经补齐，留一段说明只会误导读者。
    expect(drawerSource).not.toContain('logsGap');
  });

  it('模板下载生成真实 CSV 文件，不是空函数', () => {
    expect(drawerSource).toContain('tourist_import_template.csv');
    expect(drawerSource).toContain('URL.createObjectURL');
  });
});
