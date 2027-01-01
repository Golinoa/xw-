import { describe, expect, it, vi } from 'vitest';

import {
  fetchAllPages,
  LOOKUP_MAX_PAGES,
  LOOKUP_PAGE_SIZE,
  optionsWithPins,
} from './lookup-options';

interface Row {
  id: string;
  name: string;
}

/** 模拟服务端按 page/pageSize 切片，total 为全量条数。 */
function pagedSource(total: number) {
  const all: Row[] = Array.from({ length: total }, (_, index) => ({
    id: `id-${index + 1}`,
    name: `项${index + 1}`,
  }));
  const calls: Array<{ page: number; pageSize: number }> = [];
  const fetchPage = vi.fn(async (page: number, pageSize: number) => {
    calls.push({ page, pageSize });
    const start = (page - 1) * pageSize;
    return { items: all.slice(start, start + pageSize), total };
  });
  return { all, calls, fetchPage };
}

describe('fetchAllPages：逐页拉全，超过单页 100 条不再丢项', () => {
  it('无数据时只发一页请求就停', async () => {
    const { fetchPage } = pagedSource(0);

    const result = await fetchAllPages(fetchPage);

    expect(result).toEqual([]);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(1, LOOKUP_PAGE_SIZE);
  });

  it('恰好 1 页时不再请求第 2 页', async () => {
    const { fetchPage } = pagedSource(30);

    const result = await fetchAllPages(fetchPage);

    expect(result).toHaveLength(30);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('120 条时翻到第 2 页，第 101 条在结果里', async () => {
    const { fetchPage } = pagedSource(120);

    const result = await fetchAllPages(fetchPage);

    expect(result).toHaveLength(120);
    expect(result[100]).toEqual({ id: 'id-101', name: '项101' });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage).toHaveBeenNthCalledWith(1, 1, 100);
    expect(fetchPage).toHaveBeenNthCalledWith(2, 2, 100);
  });

  it('服务端 total 偏小但本页满页且后续页仍有数据时，继续翻页而不是以 total 提前停止', async () => {
    // total=50 但第 1 页满 100 条、第 2 页还有 20 条：不再把 total 当唯一判据。
    const fetchPage = vi.fn(async (page: number) => ({
      items:
        page === 1
          ? Array.from({ length: 100 }, (_, index) => ({ id: `id-${index + 1}`, name: `项${index + 1}` }))
          : Array.from({ length: 20 }, (_, index) => ({ id: `id-${101 + index}`, name: `项${101 + index}` })),
      total: 50,
    }));

    const result = await fetchAllPages(fetchPage);

    expect(result).toHaveLength(120);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('超过翻页上限就停，防止异常 total 死循环', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: Array.from({ length: 100 }, (_, index) => ({ id: `p${page}-${index}`, name: 'x' })),
      total: 999_999,
    }));

    const result = await fetchAllPages(fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(LOOKUP_MAX_PAGES);
    expect(result).toHaveLength(LOOKUP_MAX_PAGES * 100);
  });
});

describe('optionsWithPins：钉住已选/历史值并去重', () => {
  it('钉住项排在前面，且与基础列表重复的值只保留一次', () => {
    const base = [
      { label: '山水国旅', value: 'a' },
      { label: '大地旅行社', value: 'b' },
    ];
    const pinned = [{ label: '山水国旅', value: 'a' }];

    expect(optionsWithPins(base, pinned)).toEqual([
      { label: '山水国旅', value: 'a' },
      { label: '大地旅行社', value: 'b' },
    ]);
  });

  it('钉住项不在基础列表里时补到首位', () => {
    const base = [{ label: '山水国旅', value: 'a' }];
    const pinned = [{ label: '停用导游', value: 'g-old' }];

    expect(optionsWithPins(base, pinned)).toEqual([
      { label: '停用导游', value: 'g-old' },
      { label: '山水国旅', value: 'a' },
    ]);
  });

  it('空钉住项时原样返回基础列表顺序', () => {
    const base = [
      { label: '甲', value: '1' },
      { label: '乙', value: '2' },
    ];

    expect(optionsWithPins(base, [])).toEqual(base);
  });
});
