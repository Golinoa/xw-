import { describe, expect, it, vi } from 'vitest';

import {
  fetchAllPagesDetailed,
  LOOKUP_MAX_PAGES,
  LookupFetchError,
  optionsWithPins,
  partialItemsOf,
} from './lookup-options';

/**
 * 第二轮对抗式复核（item 14，82300d5）：独立视角，专门打破 fetchAllPagesDetailed /
 * optionsWithPins 的终止规则、去重 key 与截断/部分失败语义。
 * 探针意图：尽量找出「多翻一页拼重复」「提前停丢数据」「误去重」「误报 truncated」。
 * 其中标注「现状」的断言记录当前实现行为；标注「期望」的断言失败即漏修证据。
 */

type Row = { id?: string; name?: string; };
const range = (from: number, count: number, prefix = 'id-'): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}${from + index}`,
    name: `项${from + index}`,
  }));

describe('对抗（二轮）：终止规则在 total 异常下的行为', () => {
  it('total=0 且数据不足一页：collected >= total 成立，只拉 1 页', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? range(0, 30) : range(30, 30),
      total: 0,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(30);
    expect(result.truncated).toBe(false);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('total 偏小（=100）但第 2 页仍有数据：满页后继续，不按 total 提前停', async () => {
    const all = range(1, 130);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: 100,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(130);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('total 偏大（=5000）+ 第 2 页空：立即停止，不消耗 maxPages，且不假装已取全', async () => {
    const fetchPage = vi.fn(async (page: number) =>
      page === 1 ? { items: range(0, 40), total: 5000 } : { items: [], total: 5000 },
    );
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(40);
    // 服务端说还有 4960 条但翻页已经返回空页：这是 total 与数据不一致，
    // 必须标 truncated 让页面提示，而不是假装已取全（第二轮复核 P1）。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('pageSize=50（调用方自定）：满页判定以实际 pageSize 为准，120 条需 3 页', async () => {
    const all = range(1, 120);
    const calls: number[] = [];
    const fetchPage = vi.fn(async (page: number, pageSize: number) => {
      calls.push(page);
      return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length };
    });
    const result = await fetchAllPagesDetailed(fetchPage, { pageSize: 50 });
    expect(result.items).toHaveLength(120);
    expect(calls).toEqual([1, 2, 3]);
    expect(result.truncated).toBe(false);
  });

  it('短页 + total 偏大 + 下一页为空：不丢数据、不误报 truncated', async () => {
    const fetchPage = vi.fn(async (page: number) =>
      page === 1 ? { items: range(0, 99), total: 101 } : { items: [], total: 101 },
    );
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(99);
    // total=101 但第 2 页空：已收 99 < 101，必须报截断（P1）。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('total_mismatch');
  });

  it('短页 + total 恰好等于已收条数 + 下一页为空：不误报 truncated', async () => {
    const fetchPage = vi.fn(async (page: number) =>
      page === 1 ? { items: range(0, 99), total: 99 } : { items: [], total: 99 },
    );
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(99);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('短页（缺 1 条）+ total 偏大 + 下一页补上缺的 1 条：不丢尾项', async () => {
    const fetchPage = vi.fn(async (page: number) =>
      page === 1 ? { items: range(0, 99), total: 100 } : { items: range(99, 1), total: 100 },
    );
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(100);
    expect(result.items.at(-1)?.id).toBe('id-99');
  });

  it('【现状】短页 + total 偏小 + 第 2 页是第 1 页尾巴（重叠页）→ 整页重复即停，后面页的数据拿不到', async () => {
    // 第 1 页 99 条，total=99（偏小但 collected 99 >= 99 成立，直接停，不翻第 2 页）
    const all = range(1, 200);
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 1) return { items: all.slice(0, 99), total: 99 };
      return { items: all.slice(50, 150), total: 99 };
    });
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(99);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('【已修】短页 + total 偏大 + 第 2 页全是已见项（offset 未前进）：整页重复即停并标 duplicate_page，不再静默截断', async () => {
    const all = range(1, 200);
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 1) return { items: all.slice(0, 99), total: 200 };
      // 第 2 页重复第 1 页（服务端 offset 未前进），第 3 页本应还有 id-100..id-200
      if (page === 2) return { items: all.slice(0, 99), total: 200 };
      return { items: all.slice(99, 101), total: 200 };
    });
    const result = await fetchAllPagesDetailed(fetchPage);
    // 期望：既然 total(200) > collected(99)，停的时候应标记 truncated 让页面提示，而不是静默截断
    expect(result.items).toHaveLength(99);
    expect(result.truncated).toBe(true);
    // 标题承诺「标 duplicate_page」：reason 决定页面文案（分页异常 vs 选项过多），必须断言，
    // 否则 reason 回归时本用例仍会通过。
    expect(result.reason).toBe('duplicate_page');
  });
});

describe('对抗（二轮）：重复页 / 部分重复页 / 服务端忽略 page', () => {
  it('服务端忽略 page、每页都返回同一满页 100 条：第 2 页整页重复即停，只翻 2 页，并标分页异常', async () => {
    const page1 = range(0, 100);
    const fetchPage = vi.fn(async () => ({ items: page1, total: 10_000 }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result.items).toHaveLength(100);
    // 服务端 total=10000 却每页都回同一页：整页重复是分页异常，不是「已取完」。
    // 停下来的同时必须 truncated=true（reason=duplicate_page），否则数据静默丢失（P1）。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('duplicate_page');
  });

  it('部分页重复但非整页重复：仍能收集到增量项，不提前停', async () => {
    // pageSize=60：页1 1..60；页2 50..110（含重复 50..60）；页3 111..130
    const pages: Record<number, Row[]> = {
      1: range(1, 60),
      2: range(50, 61),
      3: range(111, 20),
    };
    const fetchPage = vi.fn(async (page: number) => ({
      items: pages[page] ?? [],
      total: 999,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { pageSize: 60 });
    const ids = result.items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(60 + 50 + 20);
    expect(ids).toContain('id-130');
  });

  it('【现状】整页重复后不再继续——若第 3 页又有新数据会被丢弃', async () => {
    // pageSize=60：页1 1..60；页2 又回 1..60（整页重复 → 立即停）；页3 121..180（新数据永远拿不到）
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 3 ? range(121, 60) : range(1, 60),
      total: 240,
    }));
    const result = await fetchAllPagesDetailed(fetchPage, { pageSize: 60 });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result.items).toHaveLength(60);
    // total=240 而只收到 60 条：第 3 页的新数据被丢弃这件事必须被标记出来（P1）。
    expect(result.truncated).toBe(true);
    expect(result.reason).toBe('duplicate_page');
  });
});

describe('对抗（二轮）：10000 / 10001 条与 truncated 判定', () => {
  it('恰好 10000 条（100 页满页，total=10000）：total 相符，truncated=false（S1 契约）', async () => {
    const all = range(1, 10_000);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: all.length,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(LOOKUP_MAX_PAGES);
    // 数据其实已全（collected >= total 且 total 已知）：恰好 100 满页不算截断（S1 契约升级）。
    expect(result.truncated).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('10001 条：第 101 页起被丢弃，truncated=true', async () => {
    const all = range(1, 10_001);
    const calls: number[] = [];
    const fetchPage = vi.fn(async (page: number, pageSize: number) => {
      calls.push(page);
      return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length };
    });
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(10_000);
    expect(result.truncated).toBe(true);
    expect(Math.max(...calls)).toBe(100);
  });

  it('9980 条（99 满页 + 80 尾页）：不截断', async () => {
    const all = range(1, 9980);
    const fetchPage = vi.fn(async (page: number, pageSize: number) => ({
      items: all.slice((page - 1) * pageSize, page * pageSize),
      total: all.length,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(9980);
    expect(result.truncated).toBe(false);
  });

  it('total 一直报 100 但服务端永远满页：第 100 页仍满页才 truncated=true', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: range((page - 1) * 100, 100),
      total: 100,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(10_000);
    expect(result.truncated).toBe(true);
  });
});

describe('对抗（二轮）：去重 key 的稳定性与误去重风险', () => {
  it('【现状】无 id 无 value 的对象：JSON.stringify 受字段顺序影响，同一项两种顺序被当成两条（重复项）', async () => {
    const a = { name: '甲', code: 1 };
    const b = { code: 1, name: '甲' };
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? [a, b] : [],
      total: 2,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(2); // 未去重
  });

  it('【现状】id 为数字 1 与字符串 "1"：String() 归一化后被视为同一项（误去重）', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? [{ id: 1 }, { id: '1' }] : [],
      total: 2,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(1);
  });

  it('【现状】id 为空字符串 "" 时不回退 value（?? 只认 null/undefined）：两个不同 value 项被去重成 1 条', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1
        ? [{ id: '', value: 'x' }, { id: '', value: 'y' }]
        : [],
      total: 2,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(1);
  });

  it('【现状】无 id 的原始值数组（字符串）：JSON.stringify 稳定，同值去重', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? (['a', 'b', 'a'] as never) : ([] as never),
      total: 3,
    }));
    const result = await fetchAllPagesDetailed(fetchPage);
    expect(result.items).toHaveLength(2);
  });

  it('【现状】同名线路（value=name 由调用方 map）在 fetchAllPages 层按 id 保留 2 条，选项层 optionsWithPins 才去重为 1', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? [{ id: 'r1', name: '云南线' }, { id: 'r2', name: '云南线' }] : [],
      total: 2,
    }));
    const rows = await fetchAllPagesDetailed(fetchPage);
    expect(rows.items).toHaveLength(2);
    const opts = optionsWithPins(
      rows.items.map((r) => ({ label: r.name as string, value: r.name as string })),
      [],
    );
    expect(opts).toHaveLength(1); // 两条同名线路在选项层被合并成 1 条
  });
});

describe('对抗（二轮）：LookupFetchError.partial 语义', () => {
  it('第 3 页失败：partial 是前两页已去重结果（拷贝），且 fetchAllPages 同样抛 LookupFetchError', async () => {
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 3) throw new Error('page 3 boom');
      return { items: range((page - 1) * 100 + 1, 100), total: 500 };
    });
    const error_ = await fetchAllPagesDetailed(fetchPage).catch((error_) => error_);
    expect(error_).toBeInstanceOf(LookupFetchError);
    const partial = partialItemsOf<Row>(error_).map((item) => item.id);
    expect(partial).toHaveLength(200);
    expect(partial[0]).toBe('id-1');
    expect(partial.at(-1)).toBe('id-200');
    // partial 是拷贝：原 error_.partial 不受后续影响
    (error_ as LookupFetchError).partial.push({ id: 'x' });
    expect(partial).toHaveLength(200);
  });

  it('第 1 页就失败：partial 为空数组，调用方应走整体错误态', async () => {
    const fetchPage = vi.fn(async () => {
      throw new Error('page 1 boom');
    });
    const error_ = await fetchAllPagesDetailed(fetchPage).catch((error_) => error_);
    expect(error_).toBeInstanceOf(LookupFetchError);
    expect(partialItemsOf(error_)).toEqual([]);
    expect((error_ as LookupFetchError).partial).toEqual([]);
    expect((error_ as LookupFetchError).original).toBeInstanceOf(Error);
    expect((error_ as LookupFetchError).message).toBe('page 1 boom');
  });

  it('非 Error 抛出值（字符串）：message 可读，partial 保留', async () => {
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 2) throw 'boom-string';
      return { items: range(1, 100), total: 300 };
    });
    const error_ = await fetchAllPagesDetailed(fetchPage).catch((error_) => error_);
    expect(error_).toBeInstanceOf(LookupFetchError);
    expect((error_ as LookupFetchError).message).toBe('boom-string');
    expect(partialItemsOf(error_)).toHaveLength(100);
  });
});

describe('对抗（二轮）：optionsWithPins 边界', () => {
  it('钉住值在 base 中已存在：使用 base 当前 label（主数据现状优先）', () => {
    const out = optionsWithPins(
      [{ label: '新名', value: 'v1' }],
      [{ label: '旧名', value: 'v1' }],
    );
    expect(out).toEqual([{ label: '新名', value: 'v1' }]);
  });

  it('钉住值不在 base：补在最前面；重复钉住去重', () => {
    const out = optionsWithPins(
      [{ label: 'B', value: 'b' }],
      [
        { label: '旧A', value: 'a' },
        { label: '旧A2', value: 'a' },
      ],
    );
    expect(out).toEqual([
      { label: '旧A', value: 'a' },
      { label: 'B', value: 'b' },
    ]);
  });

  it('【现状】钉住项 value 为空串：与「全部」空值选项冲突，只留 base 的「全部」', () => {
    const out = optionsWithPins(
      [{ label: '全部', value: '' }],
      [{ label: '', value: '' }],
    );
    expect(out).toEqual([{ label: '全部', value: '' }]);
  });

  it('base 含重复 value：只保留第一条', () => {
    const out = optionsWithPins(
      [
        { label: '甲1', value: 'x' },
        { label: '甲2', value: 'x' },
      ],
      [],
    );
    expect(out).toEqual([{ label: '甲1', value: 'x' }]);
  });

  it('【现状】optionsWithPins 不修改入参', () => {
    const base = [{ label: 'B', value: 'b' }];
    const pinned = [{ label: 'A', value: 'a' }];
    const out = optionsWithPins(base, pinned);
    expect(base).toEqual([{ label: 'B', value: 'b' }]);
    expect(pinned).toEqual([{ label: 'A', value: 'a' }]);
    expect(out).toHaveLength(2);
  });

  it('【现状】value 为 "0" / 数字 0 的行为（optionsWithPins 用 Set 原始值比较，类型不同视为不同项）', () => {
    const out = optionsWithPins(
      [{ label: '零', value: '0' }],
      [{ label: '旧零', value: 0 as unknown as string }],
    );
    expect(out).toHaveLength(2);
  });
});
