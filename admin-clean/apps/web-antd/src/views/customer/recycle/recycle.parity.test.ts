import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

function locate(relative: string): string {
  const candidates = [resolve(process.cwd(), relative), resolve(process.cwd(), "apps/web-antd", relative)];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, "utf8");
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error("missing source: " + relative);
}
const source = readFileSync(locate("src/views/customer/recycle/index.vue"), "utf8");

describe("客户回收站与目标站对齐", () => {
  it("表头：客户名称 电话 证件号 渠道来源 标签 删除时间 操作", () => {
    const order = ["colName", "colPhone", "colIdNumber", "colSource", "colTags", "colDeletedAt", "colAction"];
    const positions = order.map((key) => source.indexOf("business-resources.customerRecycle." + key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
  });

  it("真实接口：listDeletedCustomers / restoreCustomer", () => {
    expect(source).toContain("api.call('listDeletedCustomers'");
    expect(source).toContain("api.call('restoreCustomer'");
  });

  it("恢复 / 批量恢复 / 彻底删除都在位", () => {
    expect(source).toContain("customerRecycle.restore");
    expect(source).toContain("customerRecycle.batchRestore");
    expect(source).toContain("customerRecycle.purge");
  });

  it("彻底删除走真实接口：二次确认 + 引用冲突可读提示", () => {
    expect(source).toContain("api.call('purgeCustomers'");
    expect(source).toContain("Modal.confirm(");
    expect(source).toContain("Popconfirm");
    expect(source).toContain("'OBJECT_REFERENCED'");
    expect(source).toContain("parseBlockedCustomers(error.details)");
    expect(source).toContain("customerRecycle.purgeBlockedTitle");
    // 缺口文案必须消失：按钮不再只是解释「没有接口」。
    expect(source).not.toContain("customerRecycle.purgeGapTitle");
    expect(source).not.toContain("customerRecycle.noPurgeNotice");
  });

  it("状态齐备：加载 / 空 / 无匹配 / 错误重试 / 分页", () => {
    expect(source).toContain("customerRecycle.empty");
    expect(source).toContain("customerRecycle.emptyNoMatch");
    expect(source).toContain("customerRecycle.retry");
    expect(source).toContain("pageSize");
  });

  it("权限门禁 customer.restore", () => {
    expect(source).toContain("PERMISSIONS.CUSTOMER_RESTORE");
    expect(source).toContain("customer-recycle-no-permission");
  });
});
