import { describe, expect, it, vi } from 'vitest';

import { fetchAllPages, LOOKUP_MAX_PAGES, LOOKUP_PAGE_SIZE } from './lookup-options';

/**
 * 对抗式复核：专门尝试打破 fetchAllPages 的「逐页拉全」假设。
 * 这些断言表达期望行为（当前实现会失败），失败输出即缺陷证据。
 */

interface Row {
  id: string;
  name: string;
}

function pagedSource(total: number, totalOverride?: (page: number) => number) {
  const all: Row[] = Array.from({ length: total }, (_, index) => ({
    id: `id-${index + 1}`,
    name: `项${index + 1}`,
  }));
  const fetchPage = vi.fn(async (page: number, pageSize: number) => {
    const start = (page - 1) * pageSize;
    return {
      items: all.slice(start, start + pageSize),
      total: totalOverride ? totalOverride(page) : total,
    };
  });
  return { all, fetchPage };
}

const UUID = '00000000-0000-4000-8000-000000000001';
export { UUID };

describe('对抗：fetchAllPages 在 1000+ 条时的完整性与可靠性', () => {
  it('超过 1000 条（1030）应完整返回，不能被翻页上限静默截断', async () => {
    const { fetchPage } = pagedSource(1030);

    const result = await fetchAllPages(fetchPage);

    expect(result, `只返回了 ${result.length} 条，第 1001-1030 条被静默丢弃`).toHaveLength(1030);
  });

  it('后端 total 首屏偏小但后续页仍有数据时，不应提前停止', async () => {
    // page1 报告 total=100，实际还有第 2 页 20 条（total 后续修正为 120）。
    const { fetchPage } = pagedSource(120, (page) => (page === 1 ? 100 : 120));

    const result = await fetchAllPages(fetchPage);

    expect(result, '第 101-120 条因首屏 total 偏小被遗漏').toHaveLength(120);
  });

  it('后端 total 在翻页过程中增长时，不应依据旧 total 提前结束', async () => {
    let total = 50;
    const all: Row[] = Array.from({ length: 150 }, (_, index) => ({
      id: `id-${index + 1}`,
      name: `项${index + 1}`,
    }));
    const fetchPage = vi.fn(async (page: number, pageSize: number) => {
      const start = (page - 1) * pageSize;
      if (page === 1) total = 150;
      return { items: all.slice(start, start + pageSize), total };
    });

    const result = await fetchAllPages(fetchPage);

    expect(result).toHaveLength(150);
  });

  it('服务端忽略 page 参数重复返回同一页时，不应把重复数据拼成 1000 条', async () => {
    const firstPage: Row[] = Array.from({ length: 100 }, (_, index) => ({
      id: `id-${index + 1}`,
      name: `项${index + 1}`,
    }));
    const fetchPage = vi.fn(async () => ({ items: firstPage, total: 100_000 }));

    const result = await fetchAllPages(fetchPage);
    const uniqueIds = new Set(result.map((item) => item.id));

    expect(uniqueIds.size, `重复数据被拼成 ${result.length} 条，唯一值仅 ${uniqueIds.size} 条`).toBe(100);
    expect(fetchPage.mock.calls.length, '重复页应触发终止，而不是跑满翻页上限').toBeLessThan(
      LOOKUP_MAX_PAGES,
    );
  });

  it('第 2 页请求失败时应抛出（调用方会丢掉第 1 页已拿到的全部选项）', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: [{ id: 'a', name: '甲' }], total: 150 })
      .mockRejectedValueOnce(new Error('page 2 boom'));

    await expect(fetchAllPages(fetchPage)).rejects.toThrow('page 2 boom');
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(LOOKUP_PAGE_SIZE).toBe(100);
  });
});
