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
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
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

  it("彻底删除说明接口缺口，不假装成功", () => {
    expect(source).toContain("customerRecycle.purgeGapTitle");
    expect(source).toContain("customerRecycle.noPurgeNotice");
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
