import { describe, expect, it, vi } from 'vitest';

import {
  fetchAllPagesDetailed,
  LOOKUP_MAX_PAGES,
  LookupFetchError,
  partialItemsOf,
} from './lookup-options';

/**
 * 第三轮对抗式复核（item 14，acc1cf1）：全新视角，专打破 fetchAllPagesDetailed 的
 * truncated / reason 判定与边界组合（0/1/99/100/101/9999/10000/10001、total 异常、
 * 重复页、pageSize 不足 100、第 N 页失败重试保留 partial）。
 * 断言写的是 acc1cf1 提交信息/注释/二轮契约明确承诺的行为；失败即本轮对抗证据。
 */

type Row = { id: string; name: string };
const range = (from: number, count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `id-${from + index}`,
    name: `项${from + index}`,
  }));

function paged(all: Row[], total: number | ((page: number) => number) = all.length) {
  return vi.fn(async (page: number, pageSize: number) => {
    const slice = all.slice((page - 1) * pageSize, page * pageSize);
    return {
      items: slice,
      total: typeof total === 'function' ? total(page) : total,
    };
  });
}

describe('第三轮对抗：条数边界', () => {
  it.each([
    [0, 0, false],
    [1, 1, false],
    [99, 99, false],
    [100, 100, false],
    [101, 101, false],
    [9999, 9999, false],
    [10001, 10001, true],
  ])('%i 条 / total=%i → truncated=%s', async (count, total, expected) => {
    const all = range(0, count);
    const fetchPage = paged(all, total);
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(Math.min(count, 10_000));
    expect(result.truncated).toBe(expected);
    if (expected) expect(result.reason).toBe('page_limit');
    else expect(result.reason).toBeNull();
  });

  it('S1 承诺：恰好 10000 条且 total=10000 不误报 truncated', async () => {
    const all = range(0, 10_000);
    const fetchPage = paged(all, 10_000);
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(LOOKUP_MAX_PAGES);
    expect(result.items).toHaveLength(10_000);
    // acc1cf1 提交信息与 journal：恰好 10000 条且 total 相符不误报。
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('S1 承诺：自定义 pageSize=30 恰好 30*maxPages 条且 total 相符也不误报', async () => {
    const all = range(0, 3000);
    const fetchPage = paged(all, 3000);
    const result = await fetchAllPagesDetailed(fetchPage, { pageSize: 30 });
    expect(result.items).toHaveLength(3000);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('S1 承诺：自定义 maxPages=2 恰好 200 条且 total 相符也不误报', async () => {
    const all = range(0, 200);
    const fetchPage = paged(all, 200);
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 2 });
    expect(result.items).toHaveLength(200);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('10000 条但 total 少报（9990）：跑满上限仍应标截断、不能假装取全', async () => {
    const all = range(0, 10_000);
    const result = await fetchAllPagesDetailed(paged(all, 9990));
    expect(result.items).toHaveLength(10_000);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it('10000 条且 total=10001：多报 1 条仍标 page_limit', async () => {
    const all = range(0, 10_000);
    const result = await fetchAllPagesDetailed(paged(all, 10_001));
    expect(result.items).toHaveLength(10_000);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });
});

describe('第三轮对抗：total 异常组合', () => {
  it('空页且 total=0（0 条）：不误报，只请求 1 页', async () => {
    const fetchPage = paged([], 0);
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ items: [], truncated: false, reason: null });
  });

  it('第 1 页返回 100 条 total=200，第 2 页空且 total 翻转为 0：不能因最新 total=0 吞掉截断', async () => {
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? page1 : [],
      total: page === 1 ? 200 : 0,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('第 1 页返回 100 条 total=200，第 2 页整页重复且 total 翻转为 0：不能静默丢数据', async () => {
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async () => ({ items: page1, total: 0 }));
    // 第 1 页 total=0 且满页会继续；第 2 页整页重复、total=0，collected(100) >= total(0)
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('duplicate_page');
  });

  it('total 缺失（undefined）且服务端忽略 page 重复满页：应保守标 duplicate_page 而不是静默截断', async () => {
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async () => ({
      items: page1,
      total: undefined as unknown as number,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('duplicate_page');
  });

  it('total 逐页增长（100→250），数据 250 条：继续翻页、最终不截断', async () => {
    const all = range(0, 250);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: page === 1 ? 100 : 250,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(250);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('total 逐页缩小（500→150），数据 150 条：短页覆盖最新 total 即停且不截断', async () => {
    const all = range(0, 150);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: page === 1 ? 500 : 150,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(150);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('空页 total 偏大（0 条 / total=10）：标 total_mismatch', async () => {
    const result = await fetchAllPagesDetailed(paged([], 10));
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('1 条 / total=2：短页后翻空页，标 total_mismatch', async () => {
    const result = await fetchAllPagesDetailed(paged(range(0, 1), 2));
    expect(result.items).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('第 N 页失败：partial 保留前 N-1 页，重试后能拿全', async () => {
    const all = range(0, 250);
    let failPage2 = true;
    const fetchPage = vi.fn(async (page: number, pageSize: number) => {
      if (failPage2 && page === 2) throw new Error('page 2 boom');
      return {
        items: all.slice((page - 1) * pageSize, page * pageSize),
        total: all.length,
      };
    });
    const error_ = await fetchAllPagesDetailed(fetchPage).catch((error_) => error_);
    expect(error_).toBeInstanceOf(LookupFetchError);
    expect(partialItemsOf<Row>(error_).map((item) => item.id)).toEqual(
      all.slice(0, 100).map((item) => item.id),
    );
    failPage2 = false;
    const retried = await fetchAllPagesDetailed(fetchPage);
    expect(retried.items).toHaveLength(250);
    expect(retried.truncated).toBe(false);
  });
});
