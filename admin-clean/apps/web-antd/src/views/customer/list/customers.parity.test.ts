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
const source = readFileSync(locate("src/views/customer/list/index.vue"), "utf8");

describe("客户管理页与目标站对齐（证据 pages/customers.json）", () => {
  it("表头 14 列顺序与目标站一致", () => {
    const order = ["colName", "colPhone", "colIdNumber", "colGender", "colAge", "colBirthday", "colSource", "colRemark", "colTags", "colAttachments", "colCreator", "colOrders", "colSpend", "colAction"];
    const positions = order.map((key) => source.indexOf("business-resources.customers." + key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
  });

  it("工具条按钮：客户标签 / 回收站 / 导出全部 / 添加客户", () => {
    expect(source).toContain("customers.tagManager");
    expect(source).toContain("customers.recycleBin");
    expect(source).toContain("customers.exportAll");
    expect(source).toContain("customers.add");
    expect(source).toContain("/customers/recycle");
  });

  it("筛选条：关键词 + 标签 + 生日", () => {
    expect(source).toContain("customers.keywordLabel");
    expect(source).toContain("customers.tagLabel");
    expect(source).toContain("customers.birthdayLabel");
    expect(source).toContain("birthdayThisMonth");
    expect(source).toContain("birthday30");
  });

  it("真实接口与查询串参数", () => {
    expect(source).toContain("api.call('listCustomers'");
    expect(source).toContain("api.call('getCustomer'");
    expect(source).toContain("api.call('deleteCustomer'");
    expect(source).toContain("keyword");
    expect(source).toContain("tagId");
  });

  it("行内操作：查看 / 编辑 / 删除", () => {
    expect(source).toContain("customers.view");
    expect(source).toContain("customers.edit");
    expect(source).toContain("customers.deleteConfirm");
  });

  it("状态齐备：加载 / 空 / 无匹配 / 错误重试 / 分页", () => {
    expect(source).toContain("customers.empty");
    expect(source).toContain("customers.emptyNoMatch");
    expect(source).toContain("customers.loadFailed");
    expect(source).toContain("customers.retry");
    expect(source).toContain("Pagination");
  });

  it("导出走真实接口：带当前筛选与所选 ID，下载文件名含日期", () => {
    expect(source).toContain("api.call('exportCustomers'");
    expect(source).toContain("customerExportFilename(new Date())");
    expect(source).toContain("downloadCsv(csvDocument(");
    expect(source).toContain("customerIds: selectedRowKeys.value");
    expect(source).toContain("customers.exportEmpty");
    expect(source).toContain("customers.exportTruncated");
    // 缺口文案必须消失：按钮不再只是解释「没有接口」。
    expect(source).not.toContain("customers.exportGapTitle");
    expect(source).not.toContain("customers.exportGapNotice");
  });

  it("生日筛选走服务端参数，不再用缺口提示糊过去", () => {
    // 回归：曾经下拉可选但契约没有 birthday 参数，选中后结果不变、只多一行解释文字。
    expect(source).not.toContain("birthdayGapNote");
    // 参数进请求体、下拉变化触发重新查询、URL 里能还原同一个筛选。
    expect(source).toContain("...(state.birthday ? { birthday: state.birthday } : {})");
    expect(source).toContain("void applyState({ birthday: isBirthdayWindow(value) ? value : undefined, page: 1 });");
    expect(source).toContain("if (current.birthday) query.birthday = current.birthday;");
  });

  it("证件号/年龄/生日/备注按行补详情渲染，性别改用契约字段", () => {
    expect(source).toContain("async function enrichRows(");
    expect(source).toContain("ROW_DETAIL_CONCURRENCY = 4");
    expect(source).toContain(">{{ rowDetailCell(rowDetail(record.id).idNumberMasked) }}</td>");
    expect(source).toContain("computeAge(rowDetail(record.id).birthday)");
    expect(source).toContain("rowDetailCell(rowDetail(record.id).birthday)");
    expect(source).toContain("rowDetailCell(rowDetail(record.id).remark)");
    // 证件号 → 性别（迁移 20261216100004 起由契约 gender 提供）→ 年龄 三列相邻，顺序不能串。
    expect(source).toContain(
      [
        "{{ rowDetailCell(rowDetail(record.id).idNumberMasked) }}</td>",
        "                <td>{{ customerGenderLabel(record.gender, $t) }}</td>",
        "                <td>{{ computeAge(rowDetail(record.id).birthday) }}</td>",
      ].join("\n"),
    );
  });

  it("权限收敛 customer.read / customer.write / customer.restore", () => {
    expect(source).toContain("PERMISSIONS.CUSTOMER_READ");
    expect(source).toContain("PERMISSIONS.CUSTOMER_WRITE");
    expect(source).toContain("PERMISSIONS.CUSTOMER_RESTORE");
    expect(source).toContain("customers-no-permission");
  });
});
