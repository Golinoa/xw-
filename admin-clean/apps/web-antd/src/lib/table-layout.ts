/**
 * 全局数据表格增强：固定右侧「操作」列、让长表格在容器内滚动。
 *
 * 项目里的列表页以原生 `<table class="table oms-data-table">` 为主（没有统一
 * 的 Vue 表格封装），所以这里不要求每个页面改模板，而是在应用根层扫描所有
 * 渲染出来的 table，按表头文案标记最后一列为操作列（`data-oms-action-col`），
 * 由 `public/vendor/oms/oms-tables.css` 统一负责 sticky 与滚动样式。
 *
 * 只认「最后一列」且表头为操作/动作/Actions，避免把订单日志表的中间「操作」列
 * 误固定到右侧；同时兼容操作列没有表头文案、但最后一列全是操作按钮的表格。
 */

export const TABLE_ACTION_COLUMN_ATTR = 'data-oms-action-col';

const ACTION_LABELS = new Set([
  'action',
  'actions',
  '动作',
  '操作',
  '操作列',
]);

function normalizeLabel(text: string): string {
  return text.replaceAll(/\s+/g, '').toLowerCase();
}

export function isActionColumnLabel(text: string): boolean {
  return ACTION_LABELS.has(normalizeLabel(text));
}

function headerCellsOf(table: HTMLTableElement): HTMLTableCellElement[] {
  const headerRow = table.querySelector('thead tr');
  return headerRow ? ([...headerRow.children] as HTMLTableCellElement[]) : [];
}

function hasInteractiveControls(cell: HTMLTableCellElement): boolean {
  return cell.querySelector('button, a, input, select, [role="button"]') !== null;
}

/**
 * 找到表格的右侧操作列索引；找不到时返回 -1。
 * 只接受最后一列，防止中间同名列（如订单日志的「操作」）被误判。
 */
export function findActionColumnIndex(table: HTMLTableElement): number {
  const headerCells = headerCellsOf(table);
  if (headerCells.length === 0) return -1;
  const lastIndex = headerCells.length - 1;
  const lastLabel = headerCells[lastIndex]?.textContent ?? '';
  if (isActionColumnLabel(lastLabel)) return lastIndex;
  // 有些表头由插槽/图标渲染成空文案：仅当最后一列的数据行普遍是交互控件时才认作操作列。
  if (normalizeLabel(lastLabel) !== '') return -1;
  const dataRows = [...table.querySelectorAll('tbody tr')]
    .map((row) => [...row.children] as HTMLTableCellElement[])
    .filter((cells) => cells.length === headerCells.length && cells[lastIndex]?.colSpan === 1);
  if (dataRows.length === 0) return -1;
  const interactive = dataRows.filter((cells) =>
    hasInteractiveControls(cells[lastIndex] as HTMLTableCellElement),
  ).length;
  return interactive * 2 >= dataRows.length ? lastIndex : -1;
}

function clearTableMarks(table: HTMLTableElement): void {
  for (const cell of table.querySelectorAll<HTMLTableCellElement>(
    `[${TABLE_ACTION_COLUMN_ATTR}]`,
  )) {
    delete cell.dataset.omsActionCol;
  }
}

function markCell(cell: HTMLTableCellElement | undefined): void {
  if (!cell || cell.colSpan !== 1) return;
  cell.dataset.omsActionCol = 'true';
}

/** 给 root 下所有表格重新计算操作列标记（幂等，可反复调用）。 */
export function enhanceTableLayout(root: ParentNode = document): void {
  for (const table of root.querySelectorAll<HTMLTableElement>('table')) {
    clearTableMarks(table);
    const actionIndex = findActionColumnIndex(table);
    if (actionIndex < 0) {
      delete table.dataset.omsTableEnhanced;
      continue;
    }
    table.dataset.omsTableEnhanced = 'true';
    const headerCells = headerCellsOf(table);
    markCell(headerCells[actionIndex]);
    for (const row of table.querySelectorAll('tbody tr, tfoot tr')) {
      const cells = [...row.children] as HTMLTableCellElement[];
      // colspan 分组行/空态行长度与表头不同，不标成操作单元格。
      if (cells.length !== headerCells.length) continue;
      markCell(cells[actionIndex]);
    }
  }
}

/**
 * 启动对 DOM 增删/文案变化的监听（首屏、翻页、筛选、模态框 teleport 到 body 后都会重算）。
 * 返回停止函数。
 */
export function startTableLayoutObserver(doc: Document = document): () => void {
  enhanceTableLayout(doc);
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      enhanceTableLayout(doc);
    });
  };
  const observer = new MutationObserver(schedule);
  if (doc.body) {
    observer.observe(doc.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }
  return () => observer.disconnect();
}
