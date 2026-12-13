import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 目标站 /leads（CRM 仪表盘）内容区证据：
 * D:/Coding/UdoneOMS/udone/Docs/research/evidence/pages/leads.json
 * 文本顺序：五张 KPI（快速跟进 / 已逾期跟进 / 预计成交金额 / 本月已成交 / 本月成交率）
 * → 客户趋势（7天/30天/本月）→ 销售漏斗（新线索/需求沟通/报价中/方案确认 + 已成单/已放弃）
 * → CRM 任务中心（六个磁贴）→ AI 工作建议（处理超时）→ 今日待跟进客户（表头 9 列 + 查看全部）
 * → 团队排行榜（1 马总 成交 0 单 · 跟进 0 · 率 0%）。
 */
function locate(relative: string): string {
  const fromCwd = resolve(process.cwd(), relative);
  if (existsSync(fromCwd)) {
    return fromCwd;
  }
  return resolve(process.cwd(), 'apps/web-antd', relative);
}

const source = readFileSync(locate('src/views/crm/leads/index.vue'), 'utf8');

describe('CRM 仪表盘 · KPI 五张卡与目标站一致', () => {
  it('KPI 由 lead-dashboard-display 的纯逻辑层计算，不在页面里重算', () => {
    expect(source).toContain("from './lead-dashboard-display'");
    expect(source).toContain('dashboardKpis(');
  });

  it('不再出现与本目标站不一致的旧口径文案', () => {
    for (const stale of [
      '本月转单金额',
      '本月转单线索',
      '今日已跟进',
      '本月新增转单率',
    ]) {
      expect(source).not.toContain(stale);
    }
  });

  it('KPI 标签/副标题全部走 i18n key，便于与目标站逐字对齐', () => {
    expect(source).toContain('kpi.labelKey');
    expect(source).toContain('kpi.subKey');
  });
});

describe('CRM 仪表盘 · 区块顺序与目标站一致', () => {
  const order = [
    'crm-nav-btn',
    'crm-title',
    '客户趋势',
    '销售漏斗',
    'CRM 任务中心',
    'AI 工作建议',
    '今日待跟进客户',
    '团队排行榜',
  ];

  it('八个区块按目标站顺序出现', () => {
    let cursor = -1;
    for (const block of order) {
      const at = source.indexOf(block);
      expect(at, block + ' 必须存在').toBeGreaterThan(-1);
      expect(at, block + ' 必须排在上一块之后').toBeGreaterThan(cursor);
      cursor = at;
    }
  });

  it('销售漏斗给百分比与终态计数（已成单 / 已放弃）', () => {
    expect(source).toContain('销售漏斗');
    expect(source).toContain('已成单');
    expect(source).toContain('已放弃');
    expect(source).toContain('formatRatio');
  });

  it('去掉目标站没有的解释性提示条（金额不代表实收）', () => {
    expect(source).not.toContain('金额不代表实收');
  });
});

describe('CRM 仪表盘 · 今日待跟进客户面板', () => {
  it('表头列名与顺序对齐目标站：客户/阶段/意向/风险/电话/预算/来源/负责人/空操作列', () => {
    const heads = [
      '{{ $t(\'leads.colCustomer\') }}',
      '{{ $t(\'leads.colStage\') }}',
      '{{ $t(\'leads.colIntent\') }}',
      '{{ $t(\'leads.colRisk\') }}',
      '{{ $t(\'leads.colPhone\') }}',
      '{{ $t(\'leads.colBudget\') }}',
      '{{ $t(\'leads.colSource\') }}',
      '{{ $t(\'leads.colOwner\') }}',
    ];
    let cursor = -1;
    for (const head of heads) {
      const at = source.indexOf(head);
      expect(at, head + ' 必须存在').toBeGreaterThan(cursor);
      cursor = at;
    }
    expect(source).toContain('colspan="9"');
  });

  it('空态文案与目标站一致，并有查看全部的入口', () => {
    expect(source).toContain('暂无待跟进客户');
    expect(source).toContain('查看全部');
  });

  it('风险列复用纯逻辑层的 riskLabelKey', () => {
    expect(source).toContain('riskLabelKey(');
  });
});

describe('CRM 仪表盘 · 团队排行榜', () => {
  it('排行榜按负责人聚合，行文案含成交/跟进/率', () => {
    expect(source).toContain('rankingEntries(');
    expect(source).toContain('rankingWon');
    expect(source).toContain('rankingFollows');
    expect(source).toContain('rankingRate');
  });
});
