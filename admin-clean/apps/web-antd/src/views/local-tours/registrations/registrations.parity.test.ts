import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

function locate(relative: string): string {
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), 'apps/web-antd', relative),
  ];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf8');
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error(`missing source: ${relative}`);
}

const source = readFileSync(
  locate('src/views/local-tours/registrations/index.vue'),
  'utf8',
);

describe('报名管理页：名单读取缺口已关闭', () => {
  it('缺口提示块与缺口文案都删干净了', () => {
    expect(source).not.toContain('gapTitle');
    expect(source).not.toContain('gapBody');
    expect(source).not.toContain('alert-info');
    expect(source).not.toContain('createGroupTourBooking 这一个报名端点');
  });

  it('名单走真实端点：listLocalTourRegistrations（按团期取子资源）', () => {
    expect(source).toContain("api.call('listLocalTourRegistrations'");
    expect(source).toContain('params: { tourId: selectedDepartureId.value }');
  });

  it('名单查询带真分页与筛选参数，不是前端切片', () => {
    expect(source).toContain('page: page.value');
    expect(source).toContain('pageSize: pageSize.value');
    expect(source).toContain("sort: 'created_at'");
    expect(source).toContain('keyword: keyword.value');
    expect(source).toContain('status: statusFilter.value');
    expect(source).toContain('PAGE_SIZE_OPTIONS');
    expect(source).toContain('DEFAULT_PAGE_SIZE');
  });

  it('表头是名单列：姓名 电话 人数 报名状态 报名时间 备注 操作', () => {
    const order = [
      'colName',
      'colPhone',
      'colPeople',
      'colRegistrationStatus',
      'colCreatedAt',
      'colNote',
      'colAction',
    ];
    const positions = order.map((key) =>
      source.indexOf(`business-orders.registrations.${key}`),
    );
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((left, right) => left - right));
  });

  it('状态列读服务端 status，不由前端猜', () => {
    expect(source).toContain('registrationStatusLabelKey(row.status)');
    expect(source).toContain('registrationStatusBadgeClass(row.status)');
    expect(source).toContain('registrationNextAction(row.status).labelKey');
  });

  it('行内状态流转走 updateLocalTourRegistrationStatus，带 tourId 与 registrationId', () => {
    expect(source).toContain("api.call('updateLocalTourRegistrationStatus'");
    expect(source).toContain('params: { registrationId: row.id, tourId: selectedDepartureId.value }');
    expect(source).toContain("body: { status: action.next }");
  });

  it('电话列走统一取值：有明文用明文，否则掩码，不伪造号码', () => {
    expect(source).toContain('displayText(registrationPhoneText(row))');
  });

  it('名额汇总来自服务端 summary，不在前端累加当前页', () => {
    expect(source).toContain('rosterNumbers(rosterSummary.value)');
    expect(source).toContain('rosterSummary.value = result.summary');
    expect(source).not.toContain('items.value.reduce');
  });

  it('空态区分：没团期 / 没选团期 / 该团期没有报名', () => {
    expect(source).toContain('business-orders.registrations.emptyRegistrations');
    expect(source).toContain('business-orders.registrations.emptyDeparturesWritable');
    expect(source).toContain('business-orders.registrations.noDepartureSelected');
  });

  it('加载失败与空列表分开提示，不把错误显示成没有数据', () => {
    expect(source).toContain('loadFailed');
    expect(source).toContain('rosterLoadFailed');
    expect(source).toContain('isForbidden(error)');
    expect(source).toContain('PERMISSIONS.ORDER_READ');
    expect(source).toContain('PERMISSIONS.ORDER_WRITE');
  });

  it('报名登记仍然写真实端点，且成功后刷新名单', () => {
    expect(source).toContain("api.call('createGroupTourBooking'");
    expect(source).toContain('await loadRoster()');
  });

  it('翻页控件是真的：上一页 / 页码 / 下一页 + 每页条数', () => {
    expect(source).toContain('changePage(page - 1, pageSize)');
    expect(source).toContain('changePage(page + 1, pageSize)');
    expect(source).toContain('changePage(1, Number(($event.target as HTMLSelectElement).value))');
    expect(source).toContain('{{ page }} / {{ totalPages }}');
  });
});
