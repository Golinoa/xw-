import { describe, expect, it, vi } from 'vitest';

import { fetchAllPagesDetailed } from './lookup-options';

/**
 * 第四轮对抗补充（item 14，4a214b6）：B2「reportedTotal 只增不减」的副作用探针。
 *
 * 复核任务要求：验证 total 合法地变小时（例如服务端过滤条件变化）会不会
 * 导致长期误报 truncated=true，以及空页/重复页按「曾见过的最大 total」判
 * total_mismatch 是否合理。
 */

type Row = { id: string; name: string };
const range = (from: number, count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `id-${from + index}`,
    name: `项${from + index}`,
  }));

describe('第四轮对抗补充：total 合法变小后的长期行为', () => {
  it('第 1 页 total=500（已收 100）→ 第 2 页过滤条件变化 total=150（短页 50 条）：不误报', async () => {
    // 服务端在第 2 页换了过滤条件：total 从 500 变成 150，返回第 2 页 50 条。
    const page1 = range(0, 100);
    const page2 = range(100, 50);
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? page1 : page === 2 ? page2 : [],
      total: page === 1 ? 500 : 150,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(150);
    // 已收 150 >= 最新 total 150，短页即停；reportedTotal 仍是 500，但短页分支用 lastTotal 判。
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('total 缩小（500→150）后继续翻到空页：按最新 total 判，不再误报 total_mismatch（第四轮问题 3 已修）', async () => {
    // 第 1 页 100 条 total=500；第 2 页 100 条 total=150；第 3 页空页 total=150。
    // 数据实际只有 200 条。修法：空页兜底取 min(reportedTotal, lastTotal)=150，collected(200) >= 150 → 不截断。
    const all = range(0, 200);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: page === 1 ? 500 : 150,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(200);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('空页兜底仍能抓到真实缺口：total 一直报 200 但只取到 100 条就空页 → total_mismatch', async () => {
    // 反例守卫：取 min 不能把真实 total_mismatch 一起吞掉。
    const all = range(0, 100);
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? all : [],
      total: 200,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('total 归零抖动后空页：仍按历史最大 total 判 total_mismatch（取 min 不吞抖动）', async () => {
    // lastTotal 被保留为 500（total=0 不覆盖），min(500, 500)=500 → collected(100) < 500 → 报。
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? page1 : [],
      total: page === 1 ? 500 : 0,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('total 缩小后整页重复：按最大 total（500）判 duplicate_page → 保守（同源问题 3，本次只修空页兜底）', async () => {
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async () => ({ items: page1, total: 500 }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(100);
    // 【保守保留】重复页分支仍用 reportedTotal 判：一直报 500 且每页都回同一页，确实无法确认
    // 是「分页异常」还是「已取完」，按分页异常提示更安全（不丢数据的保守误报）。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('duplicate_page');
  });

  it('total 合法缩小 500→150 且数据恰好 150 条（满页 100 + 短页 50）：不误报', async () => {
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

  it('total 缩小 500→150 但第 2 页 total 也报 0（抖动）：不能吞掉截断', async () => {
    const all = range(0, 120);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: page === 1 ? 500 : 0,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(120);
    // 第 2 页 total=0 视为抖动，totalWasReset=true → 短页不提前停，继续翻第 3 页空页；
    // 空页兜底 collected(120) < reportedTotal(500) → total_mismatch。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });
});
