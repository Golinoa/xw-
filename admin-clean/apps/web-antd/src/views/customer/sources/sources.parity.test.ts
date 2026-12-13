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
const source = readFileSync(locate("src/views/customer/sources/index.vue"), "utf8");

describe("客户来源渠道页与目标站对齐（证据 pages/settings_customer_sources.json）", () => {
  it("表头只有 名称 / 排序 / 状态 / 操作 四列（目标站没有上级列）", () => {
    const order = ["colName", "colSort", "colStatus", "colAction"];
    const positions = order.map((key) => source.indexOf("business-resources.customerSources." + key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(source).not.toContain("customerSources.colParent");
  });

  it("工具条：添加渠道", () => {
    expect(source).toContain("customerSources.add");
    expect(source).toContain("openCreate");
  });

  it("每行三个动作：添加(子级) / 编辑 / 删除", () => {
    expect(source).toContain("customerSources.addChild");
    expect(source).toContain("customerSources.edit");
    expect(source).toContain("customerSources.delete");
  });

  it("真实接口：listCustomerSources / create / update / delete", () => {
    expect(source).toContain("api.call('listCustomerSources'");
    expect(source).toContain("api.call('createCustomerSource'");
    expect(source).toContain("api.call('updateCustomerSource'");
    expect(source).toContain("api.call('deleteCustomerSource'");
    expect(source).toContain("includeInactive");
  });

  it("弹窗字段与必填：名称 / 上级 / 排序 / 启用", () => {
    expect(source).toContain("customerSources.formName");
    expect(source).toContain("customerSources.formParent");
    expect(source).toContain("customerSources.formSort");
    expect(source).toContain("customerSources.formActive");
    expect(source).toContain("customerSources.nameRequired");
  });

  it("状态齐备：加载 / 空 / 错误重试 / 总条数", () => {
    expect(source).toContain("customerSources.empty");
    expect(source).toContain("customerSources.loadFailed");
    expect(source).toContain("customerSources.retry");
    expect(source).toContain("customerSources.total");
  });

  it("权限收敛 customer.read / customer.write", () => {
    expect(source).toContain("PERMISSIONS.CUSTOMER_READ");
    expect(source).toContain("PERMISSIONS.CUSTOMER_WRITE");
    expect(source).toContain("customer-sources-no-permission");
  });
});
