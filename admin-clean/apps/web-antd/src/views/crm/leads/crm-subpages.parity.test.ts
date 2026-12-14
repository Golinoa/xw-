import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 目标站 CRM 五页内容区静态对齐（leads_pool / leads_trash / leads_settings / leads_list）。
 *
 * 证据：D:/Coding/UdoneOMS/udone/Docs/research/evidence/pages/*.json
 * 每页内容区结构固定为：一行 CRM 导航（.crm-nav-btn × 5）→ crm-title 标题 + 副标题
 * → 页面主体区块。这里用「读源码断言结构」的方式盯住：页头共用、表头逐列、空态、
 * 分页、真实接口调用，防止以后被改回 ov-page-title、凭空换列，或把真接口退回成假控件。
 */
function locate(relative: string): string {
  const fromCwd = resolve(process.cwd(), relative);
  if (existsSync(fromCwd)) return fromCwd;
  return resolve(process.cwd(), 'apps/web-antd', relative);
}

function read(relative: string): string {
  return readFileSync(locate(relative), 'utf8');
}

/** 从 <thead>…</thead> 里按出现顺序取出 group.colXxx 的词条名（不带前缀）。 */
function theadKeys(source: string, group: string): string[] {
  const start = source.indexOf('<thead>');
  const end = source.indexOf('</thead>');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const block = source.slice(start, end);
  const prefix = group + '.';
  const keys: string[] = [];
  let cursor = block.indexOf(prefix);
  while (cursor !== -1) {
    let index = cursor + prefix.length;
    let stop = index;
    while (stop < block.length) {
      const ch = block[stop] ?? '';
      if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'))) break;
      stop += 1;
    }
    keys.push(block.slice(index, stop));
    index = stop;
    cursor = block.indexOf(prefix, index);
  }
  return keys;
}

const pages = {
  list: 'src/views/crm/leads/list/index.vue',
  pool: 'src/views/crm/leads/pool/index.vue',
  settings: 'src/views/crm/leads/settings/index.vue',
  trash: 'src/views/crm/leads/trash/index.vue',
};

describe.each(Object.entries(pages))('CRM 子页 %s · 内容区顶部', (_name, file) => {
  const source = read(file);

  it('复用共用页头（一行 CRM 导航 + crm-title），不再有 ov-page-title', () => {
    expect(source).toContain('CrmPageHeader');
    expect(source).toContain("from '../crm-page-header.vue'");
    expect(source).not.toContain('ov-page-title');
  });
});

describe('CRM 公海页 · 表头与操作对齐目标站（11 列）', () => {
  const source = read(pages.pool);

  it('表头逐列且顺序一致', () => {
    expect(theadKeys(source, 'leadPool')).toEqual([
      'colName',
      'colPhone',
      'colDestination',
      'colDepartureCity',
      'colDepartureDate',
      'colBudget',
      'colStage',
      'colSource',
      'colOriginalOwner',
      'colCreatedAt',
      'colAction',
    ]);
  });

  it('行模型走 pool/lead-pool-table，空态列跨度 11', () => {
    expect(source).toContain('toPoolTableRows');
    expect(source).toContain('colspan="11"');
    expect(source).toContain("$t('leadPool.emptyNow')");
  });

  it('「原负责人」展示 previousOwnerName，不拿当前负责人顶替', () => {
    expect(source).toContain('row.previousOwner');
    expect(source).not.toContain('row.originalOwner');
  });

  it('回收阈值读自线索设置（getLeadSettings），不是写死的常量', () => {
    expect(source).toContain("api.call('getLeadSettings'");
    expect(source).toContain("$t('leadPool.recycleNote'");
    expect(source).toContain('data-testid="pool-recycle-note"');
  });

  it('认领是真接口 claimLead，带二次确认与版本号', () => {
    expect(source).toContain("api.call('claimLead'");
    expect(source).toContain('version: row.version');
    expect(source).toContain('Popconfirm');
    expect(source).toContain("$t('leadPool.claimConfirm')");
  });

  it('不保留目标站没有的排序下拉', () => {
    expect(source).not.toContain('sortOptions');
    expect(source).not.toContain('sortPoolRows');
  });
});

describe('CRM 回收站页 · 表头与操作对齐目标站（12 列）', () => {
  const source = read(pages.trash);

  it('表头逐列且顺序一致', () => {
    expect(theadKeys(source, 'leadTrash')).toEqual([
      'colNumber',
      'colName',
      'colPhone',
      'colDestination',
      'colDepartureCity',
      'colDepartureDate',
      'colBudget',
      'colStage',
      'colSource',
      'colOwner',
      'colDeletedAt',
      'colAction',
    ]);
  });

  it('行模型走 trash/lead-trash-table，空态列跨度 12', () => {
    expect(source).toContain('toTrashTableRows');
    expect(source).toContain('colspan="12"');
    expect(source).toContain("$t('leadTrash.emptyNow')");
  });

  it('恢复走真实 followUpLead，把阶段推回需求沟通', () => {
    expect(source).toContain("api.call('followUpLead'");
    expect(source).toContain("stage: 'contacting'");
    expect(source).toContain('clampRestoreDetail');
  });

  it('页面不再挂「没有删除/恢复端点」的缺口说明', () => {
    expect(source).not.toContain('noSoftDelete');
    expect(source).not.toContain('deleted_at');
  });
});

describe('CRM 设置页 · 公海设置 + 阶段管理（真读写）', () => {
  const source = read(pages.settings);

  it('两块主体与目标站一致：公海设置、阶段管理', () => {
    expect(source).toContain('data-testid="crm-settings-pool"');
    expect(source).toContain('data-testid="crm-settings-stages"');
    expect(source).toContain("$t('leadSettings.poolTitle')");
    expect(source).toContain("$t('leadSettings.stageTitle')");
    expect(source).toContain("$t('leadSettings.poolTimeoutHint')");
    expect(source).toContain("$t('leadSettings.stageHint')");
  });

  it('表单逻辑来自 ./lead-settings-config（收敛、提交、比对）', () => {
    expect(source).toContain('leadSettingsForm(');
    expect(source).toContain('leadSettingsPayload(');
    expect(source).toContain('sameLeadSettings(');
    expect(source).toContain('stageConfigRows()');
    expect(source).toContain("from './lead-settings-config'");
  });

  it('真实接口：先 GET 读、再 PUT 存、存完回读比对', () => {
    expect(source).toContain("api.call('getLeadSettings'");
    expect(source).toContain("api.call('updateLeadSettings'");
    expect(source).toContain("$t('leadSettings.readBackMismatch')");
    expect(source).toContain('data-testid="settings-save"');
    expect(source).not.toContain("api.call('getCompanySettings'");
  });

  it('四个可改字段都有真实控件（超时天数、回收规则、分配上限、重复手机号）', () => {
    expect(source).toContain('data-testid="settings-auto-recycle-days"');
    expect(source).toContain('data-testid="settings-recycle-rule"');
    expect(source).toContain('data-testid="settings-assign-limit"');
    expect(source).toContain('data-testid="settings-allow-duplicate-phone"');
    expect(source).toContain('v-model:value="form.autoRecycleDays"');
    expect(source).toContain('v-model:checked="form.allowDuplicatePhone"');
  });

  it('没有缺口文案，也没有置灰的假按钮', () => {
    expect(source).not.toContain('gapNote');
    expect(source).not.toContain('settings-readonly-gap');
    expect(source).not.toContain('addStage');
    expect(source).not.toContain("$t('leadSettings.readOnly') + ' / '");
  });

  it('权限门控跟着后端权限走：读 order.read、写 settings.manage', () => {
    expect(source).toContain('PERMISSIONS.ORDER_READ');
    expect(source).toContain('PERMISSIONS.SETTINGS_MANAGE');
  });
});

describe('CRM 线索列表页 · 顶部换成共用页头', () => {
  const source = read(pages.list);

  it('页头标题仍用 CRM 线索文案', () => {
    expect(source).toContain("$t('shell.menu.crmLeads')");
    expect(source).toContain("$t('leads.description')");
  });
});
