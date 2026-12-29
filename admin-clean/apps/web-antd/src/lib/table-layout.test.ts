import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  enhanceTableLayout,
  findActionColumnIndex,
  isActionColumnLabel,
  TABLE_ACTION_COLUMN_ATTR,
} from './table-layout';

function tableWith(headers: string[], rows: string[][]): HTMLTableElement {
  const head = headers.map((label) => `<th>${label}</th>`).join('');
  const body = rows
    .map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
    .join('');
  document.body.innerHTML = `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  return document.querySelector('table')!;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('全局表格操作列标记', () => {
  it('只把最后一列「操作」及对应数据单元格标记为固定操作列', () => {
    const table = tableWith(['名称', '操作'], [
      ['线路 A', '<button>编辑</button>'],
      ['线路 B', '<button>删除</button>'],
    ]);
    enhanceTableLayout(document);

    const headers = table.querySelectorAll<HTMLTableCellElement>('thead th');
    expect(headers[0]?.dataset.omsActionCol).toBeUndefined();
    expect(headers[1]?.dataset.omsActionCol).toBe('true');
    const rows = table.querySelectorAll<HTMLTableRowElement>('tbody tr');
    expect(rows[0]?.cells[0]?.dataset.omsActionCol).toBeUndefined();
    expect(rows[0]?.cells[1]?.dataset.omsActionCol).toBe('true');
    expect(rows[1]?.cells[1]?.dataset.omsActionCol).toBe('true');
    expect(table.dataset.omsTableEnhanced).toBe('true');
  });

  it('中间列叫「操作」但最后一列不是操作时不误固定（订单日志表场景）', () => {
    const table = tableWith(['时间', '操作', '详情'], [
      ['10:00', '创建订单', 'SO-1'],
      ['10:05', '锁团', 'SO-2'],
    ]);
    expect(findActionColumnIndex(table)).toBe(-1);
    enhanceTableLayout(document);
    expect(table.querySelectorAll(`[${TABLE_ACTION_COLUMN_ATTR}]`)).toHaveLength(0);
  });

  it('支持英文 Actions 与无表头但末列全是按钮的表格', () => {
    const english = tableWith(['Name', 'Actions'], [['A', '<a href="#">Edit</a>']]);
    expect(findActionColumnIndex(english)).toBe(1);

    const noLabel = tableWith(['名称', ''], [
      ['A', '<button>编辑</button>'],
      ['B', '<button>删除</button>'],
    ]);
    expect(findActionColumnIndex(noLabel)).toBe(1);
  });

  it('无表头且末列为纯文本时不标记；colspan 行不误标', () => {
    const plain = tableWith(['名称', ''], [
      ['A', '备注一'],
      ['B', '备注二'],
    ]);
    expect(findActionColumnIndex(plain)).toBe(-1);

    document.body.innerHTML = `<table><thead><tr><th>名称</th><th>操作</th></tr></thead><tbody>
      <tr><td colspan="2">暂无数据</td></tr>
      <tr><td>A</td><td><button>编辑</button></td></tr>
    </tbody></table>`;
    enhanceTableLayout(document);
    const rows = document.querySelectorAll<HTMLTableRowElement>('tbody tr');
    expect(rows[0]?.querySelectorAll(`[${TABLE_ACTION_COLUMN_ATTR}]`)).toHaveLength(0);
    expect(rows[1]?.cells[1]?.dataset.omsActionCol).toBe('true');
  });

  it('表头变化后重新增强会清除旧标记并重新计算', () => {
    const table = tableWith(['名称', '操作'], [['A', '<button>编辑</button>']]);
    enhanceTableLayout(document);
    expect(findActionColumnIndex(table)).toBe(1);

    table.querySelector('thead tr')!.lastElementChild!.textContent = '备注';
    enhanceTableLayout(document);
    expect(findActionColumnIndex(table)).toBe(-1);
    expect(table.querySelectorAll(`[${TABLE_ACTION_COLUMN_ATTR}]`)).toHaveLength(0);
    expect(table.dataset.omsTableEnhanced).toBeUndefined();
  });

  it('识别常见操作列表头文案', () => {
    expect(isActionColumnLabel('操作')).toBe(true);
    expect(isActionColumnLabel(' 操作列 ')).toBe(true);
    expect(isActionColumnLabel('Actions')).toBe(true);
    expect(isActionColumnLabel('action')).toBe(true);
    expect(isActionColumnLabel('客单价')).toBe(false);
    expect(isActionColumnLabel('')).toBe(false);
  });
});

describe('全局表格样式规则', () => {
  function locate(relative: string): string {
    for (const candidate of [
      resolve(process.cwd(), relative),
      resolve(process.cwd(), 'apps/web-antd', relative),
    ]) {
      try {
        readFileSync(candidate, 'utf8');
        return candidate;
      } catch {
        continue;
      }
    }
    throw new Error('missing source: ' + relative);
  }

  it('公共 oms-tables.css 提供滚动容器、表头吸顶与操作列 sticky 规则', () => {
    const css = readFileSync(locate('public/vendor/oms/oms-tables.css'), 'utf8');
    expect(css).toContain('[data-oms-action-col]');
    expect(css).toMatch(/\.oms-table-scroll[\s\S]*max-height:\s*var\(--oms-table-max-height/);
    expect(css).toMatch(/\.table-responsive[\s\S]*overflow:\s*auto/);
    expect(css).toMatch(/thead\s*>\s*tr\s*>\s*th[\s\S]*position:\s*sticky/);
    expect(css).toMatch(/\[data-oms-action-col\][\s\S]*position:\s*sticky[\s\S]*right:\s*0/);
  });
});
