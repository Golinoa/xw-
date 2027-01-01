import { describe, expect, it, vi } from 'vitest';

import {
  fetchAllPagesDetailed,
  lookupTruncatedMessageKey,
  LOOKUP_MAX_PAGES,
  LOOKUP_PAGE_SIZE,
  type LookupTruncatedReason,
} from './lookup-options';

/**
 * 第四轮对抗式复核（item 14，4a214b6）：全新视角，专打破本轮新引入的
 * lastPageCount / addedOnLastPage / lastTotal / totalWasReset / reportedTotal 只增不减
 * 组合判据，以及 lookupTruncatedMessageKey。
 *
 * 断言分两类：
 *  - 契约不变量（不变量式断言，不依赖具体实现）：一旦失败即为阻断证据；
 *  - 【现状】断言：记录当前实现的实际行为（用于暴露与承诺不一致的地方），
 *    失败不影响「本轮是否修好」的判断，仅作为风险记录。
 */

type Row = { id: string; name: string };
const range = (from: number, count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `id-${from + index}`,
    name: `项${from + index}`,
  }));

/** 按 total 参数取页（total 可以是每页不同的函数）。 */
function paged(all: Row[], total: number | ((page: number) => number) = all.length) {
  return vi.fn(async (page: number, pageSize: number) => ({
    items: all.slice((page - 1) * pageSize, page * pageSize),
    total: typeof total === 'function' ? total(page) : total,
  }));
}

describe('第四轮对抗：page_limit 判定在 pageSize/maxPages 组合下', () => {
  // 契约：恰好 maxPages × pageSize 条且 total 相符（已知、被已收覆盖、末页无重叠）→ 不截断。
  const combos: Array<[number, number]> = [
    [1, 1],
    [10, 1],
    [30, 1],
    [100, 1],
    [1, 3],
    [10, 3],
    [30, 2],
    [30, 3],
    [100, 2],
    [100, 100],
  ];
  it.each(combos)('pageSize=%i maxPages=%i 恰好 maxPages×pageSize 条且 total 相符 → 不截断', async (pageSize, maxPages) => {
    const all = range(0, pageSize * maxPages);
    const fetchPage = paged(all, all.length);
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages, pageSize });
    expect(result.items).toHaveLength(all.length);
    expect(fetchPage).toHaveBeenCalledTimes(maxPages);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it.each(combos)('pageSize=%i maxPages=%i 总数多 1 条 → 截断 page_limit', async (pageSize, maxPages) => {
    const all = range(0, pageSize * maxPages + 1);
    const fetchPage = paged(all, all.length);
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages, pageSize });
    expect(result.items).toHaveLength(pageSize * maxPages);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it.each(combos)('pageSize=%i maxPages=%i 总数少 1 条（尾页短页）→ 不截断', async (pageSize, maxPages) => {
    const all = range(0, pageSize * maxPages - 1);
    const fetchPage = paged(all, all.length);
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages, pageSize });
    expect(result.items).toHaveLength(all.length);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('pageSize=100 maxPages=100 恰好 10000 条（默认上限）→ 不截断', async () => {
    const all = range(0, LOOKUP_PAGE_SIZE * LOOKUP_MAX_PAGES);
    const result = await fetchAllPagesDetailed(paged(all, all.length));
    expect(result.items).toHaveLength(10_000);
    expect(result.truncated).toBe(false);
  });
});

describe('第四轮对抗：末页满页但 total 少于已收（少报/失真）', () => {
  it('服务端一直报 total=100 但每页都回新数据：跑满上限必须 page_limit', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: range((page - 1) * 100, 100),
      total: 100,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3 });
    expect(result.items).toHaveLength(300);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it('total 少报 1 条（=299）且恰好 300 条（3×100）→ 必须 page_limit', async () => {
    const all = range(0, 300);
    const result = await fetchAllPagesDetailed(paged(all, 299), { maxPages: 3 });
    expect(result.items).toHaveLength(300);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it('total 少报 1 条（=299）但数据只有 299 条（尾页 99 短页）→ 不截断', async () => {
    const all = range(0, 299);
    const result = await fetchAllPagesDetailed(paged(all, 299), { maxPages: 3 });
    expect(result.items).toHaveLength(299);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('total 少报（=299）但数据 300 条（末页满页）→ 必须 page_limit（现状风险：可能漏报）', async () => {
    const all = range(0, 300);
    const result = await fetchAllPagesDetailed(paged(all, 299), { maxPages: 3 });
    // 这一条与上一条是同一场景的两个方向：299 条不截断、300 条要截断。
    expect(result.items).toHaveLength(300);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });
});

describe('第四轮对抗：末页满页但整页重复/部分重叠', () => {
  it('末页整页重复（服务端忽略 page）→ 停在第 2 页并标 duplicate_page', async () => {
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async () => ({ items: page1, total: 500 }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3 });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result.items).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('duplicate_page');
  });

  it('末页（第 3 页）与前页部分重叠（增量不足一页）→ page_limit', async () => {
    const pages: Record<number, Row[]> = {
      1: range(0, 100),
      2: range(100, 100),
      3: range(150, 100), // 与前页重叠 50 条
    };
    const fetchPage = vi.fn(async (page: number) => ({
      items: pages[page] ?? [],
      total: 999,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3 });
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it('末页（第 3 页）与前页部分重叠但 total 说已取全（=250）→ 现状仍 page_limit（保守）', async () => {
    const pages: Record<number, Row[]> = {
      1: range(0, 100),
      2: range(100, 100),
      3: range(150, 100),
    };
    const fetchPage = vi.fn(async (page: number) => ({
      items: pages[page] ?? [],
      total: 250,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3 });
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });
});

describe('第四轮对抗：total 缺失 / 归零 / 抖动 / 合法缩小', () => {
  it('total 全程缺失且跑满上限 → 必须 page_limit（无法确认取全）', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: range((page - 1) * 100, 100),
      total: undefined as unknown as number,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3 });
    expect(result.items).toHaveLength(300);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it('total 全程缺失但第 1 页短页 → 现状不截断（total 缺失时短页直接停）', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? range(0, 30) : [],
      total: undefined as unknown as number,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3 });
    expect(result.items).toHaveLength(30);
    // 【现状】total 缺失时按 collected >= reportedTotal(0) 停，且 finish(null) 不标截断。
    expect(result.truncated).toBe(false);
  });

  it('total 归零抖动（第 1 页 200 → 第 2 页 0）且第 2 页短页：不能静默吞掉截断', async () => {
    const all = range(0, 120);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: page === 1 ? 200 : 0,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(120);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('total 合法缩小 500→150（数据 150 条）：不误报 truncated', async () => {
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

  it('total 合法缩小 500→150 但跑满 maxPages=2 恰好 150 条（末页 50 短页）→ 不截断', async () => {
    const all = range(0, 150);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: page === 1 ? 500 : 150,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 2, pageSize: 100 });
    expect(result.items).toHaveLength(150);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('total 缩小到已收条数（第 2 页 total=100 且已收 200）后第 3 页短页 → 短页按最新 total 覆盖即停、不误报', async () => {
    const all = range(0, 250);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: 100,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3, pageSize: 100 });
    expect(result.items).toHaveLength(250);
    // 第 3 页是短页（50 条），collected(250) >= lastTotal(100) → 短页覆盖即停，不标截断。
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('total 一直报 100（少报）且恰好 3×100 满页：跑满 maxPages 必须 page_limit', async () => {
    const all = range(0, 300);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: 100,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 3, pageSize: 100 });
    expect(result.items).toHaveLength(300);
    // 末页满页且 lastTotal(100) < collected(300) → 判 total 少报 → page_limit。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });
});

describe('第四轮对抗：服务端第 N 页后换过滤条件', () => {
  it('第 2 页起换过滤条件导致 id 整体位移：不产生重复 id，且截断标记不误报', async () => {
    // 第 1 页：id-0..99；第 2 页起换过滤条件：id-1000..1099（完全不同的数据）
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? range(0, 100) : range(1000 + (page - 2) * 100, 100),
      total: 200,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 2 });
    const ids = result.items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.items).toHaveLength(200);
    // total=200 且已收 200：恰好 2 页满页，按契约不截断。
    expect(result.truncated).toBe(false);
  });

  it('第 2 页起换过滤条件且总数变多（total 200→300）：必须继续翻页并标 page_limit', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: range((page - 1) * 100, 100),
      total: page === 1 ? 200 : 300,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 2 });
    expect(result.items).toHaveLength(200);
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('page_limit');
  });

  it('第 2 页起换过滤条件但 total 不变（=200）且每页都满：恰好 2 页不截断', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: range((page - 1) * 100, 100),
      total: 200,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { maxPages: 2 });
    expect(result.items).toHaveLength(200);
    expect(result.truncated).toBe(false);
  });
});

describe('第四轮对抗：lookupTruncatedMessageKey 与 reason 映射', () => {
  it('未截断 → null（即使 reason 有值也不提示）', () => {
    expect(lookupTruncatedMessageKey({ truncated: false, reason: 'page_limit' })).toBeNull();
    expect(lookupTruncatedMessageKey({ truncated: false, reason: null })).toBeNull();
  });

  it('page_limit → lookupTruncated', () => {
    expect(lookupTruncatedMessageKey({ truncated: true, reason: 'page_limit' })).toBe(
      'shell.common.lookupTruncated',
    );
  });

  it('duplicate_page / total_mismatch → lookupPagingAbnormal', () => {
    expect(lookupTruncatedMessageKey({ truncated: true, reason: 'duplicate_page' })).toBe(
      'shell.common.lookupPagingAbnormal',
    );
    expect(lookupTruncatedMessageKey({ truncated: true, reason: 'total_mismatch' })).toBe(
      'shell.common.lookupPagingAbnormal',
    );
  });

  it('truncated=true 但 reason=null → 现状回退到 lookupTruncated（不崩）', () => {
    expect(lookupTruncatedMessageKey({ truncated: true, reason: null })).toBe(
      'shell.common.lookupTruncated',
    );
  });

  it('fetchAllPagesDetailed 的每个 truncated 结果都能被 lookupTruncatedMessageKey 映射到非空 key', async () => {
    const scenarios: Array<() => Promise<{ truncated: boolean; reason: LookupTruncatedReason | null }>> = [
      async () => fetchAllPagesDetailed(paged(range(0, 10_001), 10_001)),
      async () => fetchAllPagesDetailed(paged([], 10)),
      async () =>
        fetchAllPagesDetailed(
          vi.fn(async () => ({ items: range(0, 100), total: 10_000 })),
          { maxPages: 3 },
        ),
    ];
    for (const scenario of scenarios) {
      const result = await scenario();
      expect(result.truncated).toBe(true);
      expect(lookupTruncatedMessageKey(result)).not.toBeNull();
    }
  });
});
