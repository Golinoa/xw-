import {
  customerSourceListResponseSchema,
  supplierListResponseSchema,
  supplierSchema,
  tourRouteListResponseSchema,
} from '@erp/contracts';
import { expect, test } from '@playwright/test';

import { fulfillJson, installAuthStub, signIn } from './support/session';

/**
 * 阶段 3.3 的主数据三页：供应商 / 线路 / 客户来源。
 *
 * 这一批的共同点是「共享字典」：它们被订单和客户表单引用，所以迁错的代价不在本页，
 * 而在别的页面上悄悄失效（下拉消失、历史单据改名）。因此用例的重心是**请求体**：
 * 新建省略空字段、编辑用 `null` 清空、引用被占用的供应商不能删。
 *
 * 选择器口径：三页在「与目标站 1:1」重写后表单是**原生** `input/select/button`，
 * 按模态内顺序定位（`input.form-control` / `select.form-select`），保存按钮文本就是
 * `保存`（原生 button 不会插空格）。客户来源页仍是 antd 控件：antd 会给两个汉字的按钮
 * 自动插空格（`保存` → `保 存`），这类按钮用正则匹配；下拉选项必须从
 * `.ant-select-dropdown` 里点，`getByRole('option')` 命中的是 antd 隐藏的
 * a11y 镜像列表，名字是原始枚举值（`hotel`），点它没有反应。
 */

const supplier = supplierSchema.parse({
  contactName: '王经理',
  createdAt: '2026-11-20T02:00:00.000Z',
  id: 'supplier-1',
  isActive: true,
  name: '杭州假日酒店',
  phone: '0571-88880000',
  settlement: 'per_trip',
  type: 'hotel',
  updatedAt: '2026-11-20T02:00:00.000Z',
});

const supplierList = supplierListResponseSchema.parse({
  items: [supplier],
  page: 1,
  pageSize: 15,
  total: 1,
});

test('供应商列表渲染，新建时默认非月结且省略空可选字段', async ({ page }) => {
  await installAuthStub(page);

  const createdBodies: Record<string, unknown>[] = [];

  await page.route('**/api/suppliers?**', (route) => fulfillJson(route, supplierList));
  await page.route('**/api/suppliers', async (route) => {
    if (route.request().method() === 'POST') {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      createdBodies.push(body);
      return fulfillJson(
        route,
        { supplier: { ...supplier, id: 'supplier-2', name: body.name as string } },
        201,
      );
    }
    return fulfillJson(route, supplierList);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/suppliers');

  await expect(page.getByText('杭州假日酒店')).toBeVisible();
  // 结算列文案来自 supplierSettlementLabel：per_trip 已按目标站改成「非月结」（旧文案「单团结算」不再存在）。
  // 筛选卡的「结算类型」下拉里也有同名 option，所以断言收敛到行内，避免 strict 冲突。
  await expect(page.getByRole('row', { name: /杭州假日酒店/ })).toContainText('非月结');

  await page.getByRole('button', { name: '添加供应商' }).click();
  const modal = page.locator('.ant-modal');
  // 1:1 重写后表单是原生 input/select（不再是 antd Form.Item），按模态内顺序定位：
  // 文本输入依次是 名称 / 联系人 / 联系电话，类型与结算方式是两个原生 select。
  await modal.locator('input.form-control').nth(0).fill('千岛湖鱼庄');
  // 类型是必填枚举：选项 value 就是契约值，文案来自语言包（供应商类型里没有「餐厅」）。
  await modal.locator('select.form-select').nth(0).selectOption('hotel');
  await modal.locator('input.form-control').nth(1).fill('王经理');
  await modal.locator('input.form-control').nth(2).fill('0571-88880000');
  await modal.getByRole('button', { name: '保存' }).click();

  // CI 的共享机比本机慢，点完立刻断言长度会撞上请求还没发出去，统一用 poll。
  await expect.poll(() => createdBodies.length).toBe(1);
  expect(createdBodies[0]).toStrictEqual({
    contactName: '王经理',
    name: '千岛湖鱼庄',
    phone: '0571-88880000',
    settlement: 'per_trip',
    type: 'hotel',
  });
});

/**
 * 「不能删」与「删失败」必须是两种提示。
 *
 * 服务端对被应付行引用的供应商回 409 OBJECT_REFERENCED；如果前端把这一律当成
 * 普通错误弹「删除失败，请重试」，用户会反复点删除，永远得不到「去停用」这个正解。
 */
test('删除被引用供应商时提示改为停用，而不是通用失败', async ({ page }) => {
  await installAuthStub(page);

  await page.route('**/api/suppliers?**', (route) => fulfillJson(route, supplierList));
  await page.route('**/api/suppliers', (route) => fulfillJson(route, supplierList));
  await page.route('**/api/suppliers/supplier-1', (route) => {
    if (route.request().method() === 'DELETE') {
      return fulfillJson(
        route,
        {
          code: 'OBJECT_REFERENCED',
          message: 'Supplier is referenced by payable lines',
          requestId: 'req-fixture-supplier',
        },
        409,
      );
    }
    return fulfillJson(route, { supplier });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/suppliers');

  await page.getByRole('button', { name: /删\s*除/ }).click();
  await page.locator('.ant-popover').getByRole('button', { name: /删\s*除/ }).click();

  await expect(page.getByText('该供应商已被应付单据引用，不能删除；可以改为停用')).toBeVisible();
});

const routeFixture = {
  createdAt: '2026-11-20T02:00:00.000Z',
  days: 6,
  departureCity: '杭州',
  id: 'route-1',
  isActive: true,
  isSelfGroup: true,
  name: '云南六日游',
  region: '云南',
  routeType: '境内跟团',
  updatedAt: '2026-11-20T02:00:00.000Z',
};

test('新建线路：自组团标记与必填字段一起进请求体', async ({ page }) => {
  await installAuthStub(page);

  const createdBodies: Record<string, unknown>[] = [];

  // 一个 handler 同时管 GET 与 POST：列表请求带查询串，另外注册只匹配无查询串的
  // `**/api/routes` 会漏到真网络（踩过：列表空白，看起来像页面没渲染）。
  const routeList = tourRouteListResponseSchema.parse({
    items: [routeFixture],
    page: 1,
    pageSize: 15,
    total: 1,
  });
  await page.route('**/api/routes**', async (route) => {
    if (route.request().method() === 'POST') {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      createdBodies.push(body);
      return fulfillJson(route, { route: { ...routeFixture, name: body.name as string } }, 201);
    }
    return fulfillJson(route, routeList);
  });

  // 保存前会按填写的地名补建地区（ensureRegion）：没桩就打到真代理，保存直接中断。
  const regionBodies: Record<string, unknown>[] = [];
  await page.route('**/api/regions**', async (route) => {
    if (route.request().method() === 'POST') {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      regionBodies.push(body);
      return fulfillJson(
        route,
        {
          region: {
            childCount: 0,
            createdAt: '2026-12-15T02:00:00.000Z',
            id: 'region-guizhou',
            name: body.name as string,
            path: body.name as string,
            routeCount: 0,
            sortOrder: 0,
            updatedAt: '2026-12-15T02:00:00.000Z',
          },
        },
        201,
      );
    }
    return fulfillJson(route, { items: [], total: 0 });
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/routes');

  await expect(page.getByText('云南六日游')).toBeVisible();
  // 「自组」标记必须出现在类型列旁边：它影响报价口径，藏在备注里等于没有。
  // 同一页还有「自组团统计 / 自组团线路 / 自组团占比」，必须精确匹配 badge 才唯一。
  await expect(page.getByText('自组', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '添加线路' }).click();
  const modal = page.locator('.ant-modal');
  // 重写后表单是原生控件；文本输入依次是 线路名称 / 所属地区 / 出发城市。
  await modal.locator('input.form-control').nth(0).fill('贵州五日游');
  // 弹窗里有两个原生 select（类型 / 成团状态），按 id 精确取，别按顺序。
  await modal.locator('select#route-type').selectOption('domestic_group');
  await modal.locator('input.form-control').nth(1).fill('贵州');
  await modal.locator('input.form-control').nth(2).fill('杭州');
  // 弹窗里有两个数字框（天数 / 成团人数下限），天数在前。
  await modal.locator('input[type="number"]').first().fill('5');
  await modal.locator('#route-self-group').check();
  await modal.getByRole('button', { name: '保存' }).click();

  await expect.poll(() => createdBodies.length).toBe(1);
  // 天数、类型、地区、出发城市在重写后都是必填，备注为空时显式带 null；
  // 成团相关字段即使没填也要显式带上（空值走 null，不能漏字段）。
  expect(createdBodies[0]).toMatchObject({
    days: 5,
    departureCity: '杭州',
    groupDeadline: null,
    groupStatus: 'forming',
    isSelfGroup: true,
    minParticipants: null,
    name: '贵州五日游',
    region: '贵州',
    remark: null,
    routeType: 'domestic_group',
  });
  // 新地名要先落地区主数据，否则线路里的 region 只是个拼错的字符串。
  await expect.poll(() => regionBodies.length).toBe(1);
  expect(regionBodies).toEqual([{ name: '贵州' }]);
});

test('客户来源：有子渠道的不能改上级，子渠道可以移动到另一棵树下', async ({ page }) => {
  await installAuthStub(page);

  const sources = customerSourceListResponseSchema.parse({
    sources: [
      { id: 'source-root', isActive: true, name: '门店到访', parentId: null, sortOrder: 0 },
      { id: 'source-child', isActive: true, name: '老客转介绍', parentId: 'source-root', sortOrder: 1 },
      // 停用项也必须在列表里：服务端默认过滤掉它，页面不带 `includeInactive=1`
      // 就会「停用即失踪」，这一格是钉住那个参数的。
      { id: 'source-off', isActive: false, name: '展会地推', parentId: null, sortOrder: 2 },
    ],
  });

  const createdBodies: Record<string, unknown>[] = [];
  const updatedBodies: Record<string, unknown>[] = [];
  const listUrls: string[] = [];

  await page.route('**/api/customer-sources**', async (route) => {
    if (route.request().method() === 'GET') listUrls.push(route.request().url());
    // 更新走 PATCH /api/customer-sources/:sourceId；写成 PUT 会落到下面的列表分支，
    // 页面拿列表体解析 updateCustomerSource 失败，表现成「点了保存没反应」。
    if (route.request().method() === 'PATCH') {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      updatedBodies.push(body);
      return fulfillJson(route, {
        source: {
          id: 'source-child',
          isActive: (body.isActive as boolean | undefined) ?? true,
          name: body.name as string,
          parentId: (body.parentId as null | string | undefined) ?? null,
          sortOrder: (body.sortOrder as number | undefined) ?? 0,
        },
      });
    }
    if (route.request().method() === 'POST') {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      createdBodies.push(body);
      return fulfillJson(
        route,
        {
          source: {
            id: 'source-new',
            isActive: true,
            name: body.name as string,
            parentId: (body.parentId as string | undefined) ?? null,
            sortOrder: (body.sortOrder as number | undefined) ?? 0,
          },
        },
        201,
      );
    }
    return fulfillJson(route, sources);
  });

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/customers/sources');

  await expect(page.getByText('老客转介绍')).toBeVisible();
  // 表头是 名称 / 排序 / 状态 / 操作（子来源只在名称前加「└」前缀，没有单独的「上级」列）。
  await expect(page.getByText('门店到访').first()).toBeVisible();
  // 停用项要看得见、带着「停用」标签，否则页面上再也点不到「启用」。
  await expect(page.getByRole('row', { name: /展会地推/ })).toContainText('停用');
  expect(listUrls.every((url) => url.includes('includeInactive=1'))).toBe(true);

  // 只有两级：**下面还有子渠道**的来源不能改上级，否则会造出第三级。
  // 门店到访下面挂着「老客转介绍」，所以它的上级下拉锁住。
  await page
    .getByRole('row', { name: /门店到访/ })
    .getByRole('button', { name: /编\s*辑/ })
    .click();
  const lockedParent = page.locator('.ant-modal .ant-select-disabled');
  await expect(lockedParent).toHaveCount(1);
  await expect(page.getByText('该渠道下面还有子渠道，来源只有两级，不能再改上级')).toBeVisible();
  // 真正的验收点是「点开也改不了」：antd 的 disabled select 不弹面板。
  await lockedParent.click();
  await expect(page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)')).toHaveCount(0);
  await page.getByRole('button', { name: /取\s*消/ }).click();

  // 反过来，叶子节点可以移动到另一棵树下（仍是两级）。
  await page
    .getByRole('row', { name: /老客转介绍/ })
    .getByRole('button', { name: /编\s*辑/ })
    .click();
  const movableView = page.locator('.ant-modal .ant-select');
  await expect(movableView).not.toHaveClass(/ant-select-disabled/);
  // 点 select 容器本身：里面的 search input 被选中文案挡住，直接点 input 会被拦截。
  await movableView.click();
  await page
    .locator('.ant-select-dropdown:visible')
    .getByText('展会地推', { exact: true })
    .click();
  await page.locator('.ant-modal').getByRole('button', { name: /保\s*存/ }).click();
  await expect(page.getByText('渠道已保存')).toBeVisible();
  await expect.poll(() => updatedBodies.length).toBe(1);
  expect(updatedBodies[0]).toMatchObject({
    isActive: true,
    name: '老客转介绍',
    parentId: 'source-off',
    sortOrder: 1,
  });

  await page.getByRole('button', { name: '添加渠道' }).click();
  await page.getByLabel('渠道名称').fill('小红书');
  await page.getByLabel('上级渠道').click();
  await page.locator('.ant-select-dropdown').getByText('门店到访', { exact: true }).click();
  await page.locator('.ant-modal').getByRole('button', { name: /保\s*存/ }).click();

  await expect.poll(() => createdBodies.length).toBe(1);
  // 新建时 parentId 有值才带上，sortOrder 默认 0。
  expect(createdBodies[0]).toStrictEqual({ name: '小红书', parentId: 'source-root', sortOrder: 0 });
});

/** 财务角色只有 read：入口按钮不该出现，但列表必须能看（单据页面要跳过来核对）。 */
test('财务角色只能看供应商，看不到新建与操作入口', async ({ page }) => {
  await installAuthStub(page, {
    memberships: [{ organizationId: 'org-alpha', organizationName: 'Alpha Travel', role: 'finance' }],
  });

  await page.route('**/api/suppliers?**', (route) => fulfillJson(route, supplierList));
  await page.route('**/api/suppliers', (route) => fulfillJson(route, supplierList));

  await page.goto('/auth/login');
  await signIn(page);
  await page.goto('/suppliers');

  await expect(page.getByText('杭州假日酒店')).toBeVisible();
  await expect(page.getByRole('button', { name: '添加供应商' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /编\s*辑/ })).toHaveCount(0);
  // 没有写权限时页面必须明说「只读」，否则用户以为按钮丢了是故障（横幅 data-testid="suppliers-read-only"）。
  await expect(page.getByTestId('suppliers-read-only')).toBeVisible();
});
