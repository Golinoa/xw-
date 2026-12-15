import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 地区管理 1:1 静态验收（证据：udone/Docs/research/evidence/pages/regions.json）。
 * 只断言源码里必须出现/必须不出现的片段，不做渲染，避免和 playwright 抢端口。
 */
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

const source = readFileSync(locate("src/views/regions/index.vue"), "utf8");

describe("地区管理页与目标站对齐", () => {
  it("页头用目标站标题与说明", () => {
    expect(source).toContain("business-resources.regions.title");
    expect(source).toContain("business-resources.regions.description");
  });

  it("表头顺序 名称-子地区数-关联订单-订单金额-排序-操作", () => {
    const order = ["colName", "colChildren", "colOrders", "colOrderAmount", "colSort", "colAction"];
    const positions = order.map((key) => source.indexOf("business-resources.regions." + key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
  });

  it("树来自 /api/regions 主数据，不再从线路自由文本推导", () => {
    expect(source).toContain("api.call('listRegions'");
    expect(source).toContain("api.call('createRegion'");
    expect(source).toContain("api.call('updateRegion'");
    expect(source).toContain("api.call('deleteRegion'");
    expect(source).not.toContain("api.call('listRoutes'");
  });

  it("行内操作齐备：编辑 / 新增子地区 / 删除", () => {
    expect(source).toContain("regions.edit");
    expect(source).toContain("regions.addChild");
    expect(source).toContain("regions.delete");
    expect(source).toContain("openAddChild");
  });

  it("权限收敛到 route.read / route.write", () => {
    expect(source).toContain("PERMISSIONS.ROUTE_READ");
    expect(source).toContain("PERMISSIONS.ROUTE_WRITE");
    expect(source).toContain("regions-no-permission");
  });

  it("五种状态齐备", () => {
    expect(source).toContain("regions.empty");
    expect(source).toContain("regions.loadFailed");
    expect(source).toContain("regions.retry");
    expect(source).toContain("regions.footNote");
    expect(source).toContain("regions.total");
  });

  it("缺接口的 gap 文案随接口落地删掉，删除被引用要给引用数", () => {
    expect(source).not.toContain("regions.gapNotice");
    expect(source).not.toContain("regions.gapActionTitle");
    expect(source).toContain("REGION_REFERENCED");
    expect(source).toContain("childCount");
    expect(source).toContain("routeCount");
    expect(source).not.toContain("alert(");
  });
});
