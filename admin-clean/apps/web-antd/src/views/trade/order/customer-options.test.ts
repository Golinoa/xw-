import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `useCustomerOptions()` 只依赖两样外部能力：
 * - `#/store` 的 `useAuthStore()`，实际只用到 `api.call(routeKey, options)`；
 * - `#/locales` 的 `\$t()`，用于失败文案与选中项占位文案。
 *
 * 这里把两者换成可注入的桩，不去装 pinia / i18n：与 `vitest.config.ts` 里
 * 「覆盖率只统计纯逻辑模块」的口径一致——被断言的是检索参数、并发丢弃、
 * 防抖、选中项钉住这些真实业务规则（REPLICATION_SPEC §11 客户下拉）。
 */
const harness = vi.hoisted(() => ({
  call: vi.fn<(key: string, options?: { body?: unknown; params?: Record<string, string> }) => Promise<unknown>>(),
}));

vi.mock('#/store', () => ({
  useAuthStore: () => ({ api: { call: harness.call } }),
}));

vi.mock('#/locales', () => ({
  // 返回带前缀的 key，断言时能确认文案确实来自语言包而不是硬编码中文。
  $t: (key: string) => `t:${key}`,
}));

import { ApiClientError } from '#/lib/api-client';

import { useCustomerOptions } from './customer-options';

interface PageOf {
  items: { id: string; name: string }[];
}

/** 手动控制 resolve 顺序，用来验证「先发后到」的响应被丢弃。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

function page(items: { id: string; name: string }[]): PageOf {
  return { items };
}

beforeEach(() => {
  harness.call.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('客户下拉 load：检索参数与结果映射', () => {
  it('无关键字时按固定分页 + 姓名升序取前 100 条，并映射成 {label:name,value:id}', async () => {
    harness.call.mockResolvedValue(page([
      { id: 'c1', name: '张三' },
      { id: 'c2', name: '李四' },
    ]));
    const options = useCustomerOptions();

    await options.load();

    // pageSize 取契约允许的最大值（PAGE_SIZE_OPTIONS 里的 100）：
    // 客户没有全量入口，只能靠一页尽量多装 + 关键字缩小范围。
    expect(harness.call).toHaveBeenCalledTimes(1);
    expect(harness.call).toHaveBeenCalledWith('listCustomers', {
      body: { order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
    expect(options.options.value).toEqual([
      { label: '张三', value: 'c1' },
      { label: '李四', value: 'c2' },
    ]);
    expect(options.error.value).toBe('');
    expect(options.loading.value).toBe(false);
  });

  it('有关键字时把 keyword 一起送进查询体', async () => {
    harness.call.mockResolvedValue(page([{ id: 'c9', name: '王五' }]));
    const options = useCustomerOptions();

    await options.load('王五');

    expect(harness.call).toHaveBeenCalledWith('listCustomers', {
      body: { keyword: '王五', order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
    expect(options.options.value).toEqual([{ label: '王五', value: 'c9' }]);
  });

  it('空关键字不写 keyword 字段，避免无意义参数进查询串', async () => {
    harness.call.mockResolvedValue(page([]));
    const options = useCustomerOptions();

    await options.load('');

    const body = harness.call.mock.calls[0]?.[1]?.body as Record<string, unknown>;
    expect(Object.hasOwn(body, 'keyword')).toBe(false);
    expect(body.pageSize).toBe(100);
  });

  it('请求期间 loading 为真，结束后复位', async () => {
    const pending = deferred<PageOf>();
    harness.call.mockReturnValue(pending.promise);
    const options = useCustomerOptions();

    const running = options.load();
    expect(options.loading.value).toBe(true);

    pending.resolve(page([]));
    await running;
    expect(options.loading.value).toBe(false);
  });

  it('服务端契约错误时清空结果，错误文案取 ApiClientError.message', async () => {
    harness.call.mockResolvedValueOnce(page([{ id: 'c1', name: '张三' }]));
    const options = useCustomerOptions();
    await options.load();
    expect(options.options.value).toHaveLength(1);

    harness.call.mockRejectedValueOnce(
      new ApiClientError('INTERNAL_ERROR', '服务暂时不可用，请稍后重试', 500, 'req-1'),
    );
    await options.load();

    // 失败必须清空旧结果：留着上一次的客户会让用户以为筛选生效了。
    expect(options.options.value).toEqual([]);
    expect(options.error.value).toBe('服务暂时不可用，请稍后重试');
    expect(options.loading.value).toBe(false);
  });

  it('非 ApiClientError（网络中断等）退化为通用失败文案', async () => {
    harness.call.mockRejectedValue(new TypeError('Failed to fetch'));
    const options = useCustomerOptions();

    await options.load();

    expect(options.options.value).toEqual([]);
    expect(options.error.value).toBe('t:shell.orders.customerLoadFailed');
  });

  it('重试成功后清掉上一次的错误文案', async () => {
    harness.call.mockRejectedValueOnce(new TypeError('offline'));
    harness.call.mockResolvedValueOnce(page([{ id: 'c1', name: '张三' }]));
    const options = useCustomerOptions();

    await options.load();
    expect(options.error.value).toBe('t:shell.orders.customerLoadFailed');

    await options.load();
    expect(options.error.value).toBe('');
    expect(options.options.value).toEqual([{ label: '张三', value: 'c1' }]);
  });

  it('并发检索时先发后到的响应被丢弃，只保留最后一次', async () => {
    const first = deferred<PageOf>();
    const second = deferred<PageOf>();
    harness.call.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const options = useCustomerOptions();

    const outdated = options.load('张');
    const latest = options.load('李');

    second.resolve(page([{ id: 'c2', name: '李四' }]));
    await latest;
    expect(options.options.value).toEqual([{ label: '李四', value: 'c2' }]);

    // 先发的请求后到：序号已过期，结果必须丢弃，否则筛选内容会跳回上一个关键字。
    first.resolve(page([{ id: 'c1', name: '张三' }]));
    await outdated;
    expect(options.options.value).toEqual([{ label: '李四', value: 'c2' }]);
    expect(options.loading.value).toBe(false);
  });

  it('过期请求的失败也不会覆盖最新请求的状态', async () => {
    const first = deferred<PageOf>();
    const second = deferred<PageOf>();
    harness.call.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const options = useCustomerOptions();

    const outdated = options.load('张');
    const latest = options.load('李');

    second.resolve(page([{ id: 'c2', name: '李四' }]));
    await latest;

    first.reject(new ApiClientError('RATE_LIMITED', '操作过于频繁，请稍后再试', 429));
    await outdated;

    expect(options.error.value).toBe('');
    expect(options.options.value).toEqual([{ label: '李四', value: 'c2' }]);
  });
});

describe('客户下拉 search：300ms 防抖', () => {
  it('停顿窗口内的连续输入只发一次请求，关键字去首尾空格', async () => {
    vi.useFakeTimers();
    harness.call.mockResolvedValue(page([]));
    const options = useCustomerOptions();

    options.search('张');
    options.search('张 三');
    options.search('  张三  ');
    expect(harness.call).not.toHaveBeenCalled();

    // 299ms 时还没到窗口，不能发请求。
    await vi.advanceTimersByTimeAsync(299);
    expect(harness.call).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(harness.call).toHaveBeenCalledTimes(1);
    expect(harness.call).toHaveBeenCalledWith('listCustomers', {
      body: { keyword: '张三', order: 'asc', page: 1, pageSize: 100, sort: 'name' },
    });
  });

  it('停顿超过 300ms 后再次输入会重新计时并各发一次', async () => {
    vi.useFakeTimers();
    harness.call.mockResolvedValue(page([]));
    const options = useCustomerOptions();

    options.search('张');
    await vi.advanceTimersByTimeAsync(300);
    expect(harness.call).toHaveBeenCalledTimes(1);

    options.search('李');
    await vi.advanceTimersByTimeAsync(300);
    expect(harness.call).toHaveBeenCalledTimes(2);
    const second = harness.call.mock.calls[1]?.[1]?.body as Record<string, unknown>;
    expect(second.keyword).toBe('李');
  });

  it('清空关键字后防抖发出的请求不带 keyword', async () => {
    vi.useFakeTimers();
    harness.call.mockResolvedValue(page([]));
    const options = useCustomerOptions();

    options.search('张');
    options.search('   ');
    await vi.advanceTimersByTimeAsync(300);

    expect(harness.call).toHaveBeenCalledTimes(1);
    const body = harness.call.mock.calls[0]?.[1]?.body as Record<string, unknown>;
    expect(Object.hasOwn(body, 'keyword')).toBe(false);
  });
});

describe('客户下拉 ensure：编辑页/URL 还原只有 id 时补人名', () => {
  it('没有 label 时走详情接口补名字', async () => {
    harness.call.mockResolvedValue({ customer: { id: 'c1', name: '张三' } });
    const options = useCustomerOptions();

    await options.ensure('c1');

    expect(harness.call).toHaveBeenCalledWith('getCustomer', { params: { customerId: 'c1' } });
    // 选中项钉在首位，重新检索前也能显示人名而不是裸 id。
    expect(options.options.value).toEqual([{ label: '张三', value: 'c1' }]);
  });

  it('已有 label（列表页带过来）时直接用，不再发请求', async () => {
    const options = useCustomerOptions();

    await options.ensure('c1', '张三');

    expect(harness.call).not.toHaveBeenCalled();
    expect(options.options.value).toEqual([{ label: '张三', value: 'c1' }]);
  });

  it('同一 id 重复 ensure 不重复请求详情', async () => {
    harness.call.mockResolvedValue({ customer: { id: 'c1', name: '张三' } });
    const options = useCustomerOptions();

    await options.ensure('c1');
    await options.ensure('c1');

    expect(harness.call).toHaveBeenCalledTimes(1);
  });

  it('详情失败退化为占位文案，绝不把裸 id 当人名显示', async () => {
    harness.call.mockRejectedValue(new ApiClientError('NOT_FOUND', '记录不存在或已被删除', 404));
    const options = useCustomerOptions();

    await options.ensure('c1');

    expect(options.options.value).toEqual([
      { label: 't:shell.orders.customerFallback', value: 'c1' },
    ]);
    expect(options.options.value[0]?.label).not.toBe('c1');
  });

  it('id 为空（URL 上还没选客户）时什么都不做', async () => {
    const options = useCustomerOptions();

    await options.ensure('');

    expect(harness.call).not.toHaveBeenCalled();
    expect(options.options.value).toEqual([]);
  });

  it('详情返回的 id 与请求 id 不一致时以服务端返回为准（客户可能被合并）', async () => {
    harness.call.mockResolvedValue({ customer: { id: 'c-merged', name: '张三（合并后）' } });
    const options = useCustomerOptions();

    await options.ensure('c-old');

    expect(harness.call).toHaveBeenCalledWith('getCustomer', { params: { customerId: 'c-old' } });
    expect(options.options.value).toEqual([{ label: '张三（合并后）', value: 'c-merged' }]);
  });
});

describe('客户下拉 select 与 options 计算属性', () => {
  it('选中列表内已有项时就地保留，不重复插入', async () => {
    harness.call.mockResolvedValue(page([
      { id: 'c1', name: '张三' },
      { id: 'c2', name: '李四' },
    ]));
    const options = useCustomerOptions();
    await options.load();

    options.select('c2');

    // 选中项已在结果里，顺序保持不变（不因为选中被挪到首位）。
    expect(options.options.value).toEqual([
      { label: '张三', value: 'c1' },
      { label: '李四', value: 'c2' },
    ]);
  });

  it('选中项不在当前结果里时钉在首位，后续检索结果排在后面', async () => {
    harness.call.mockResolvedValue(page([{ id: 'c2', name: '李四' }]));
    const options = useCustomerOptions();
    await options.load();

    options.select('c1');

    expect(options.options.value).toEqual([
      { label: 't:shell.orders.customerFallback', value: 'c1' },
      { label: '李四', value: 'c2' },
    ]);
  });

  it('select(undefined) 清空选中，选项回到纯检索结果', async () => {
    harness.call.mockResolvedValue(page([{ id: 'c1', name: '张三' }]));
    const options = useCustomerOptions();
    await options.load();
    options.select('c1');
    expect(options.options.value).toHaveLength(1);

    options.select(undefined);

    expect(options.options.value).toEqual([{ label: '张三', value: 'c1' }]);
  });

  it('选中项在重新检索后仍可见，即使新结果里没有它', async () => {
    harness.call.mockResolvedValueOnce(page([{ id: 'c1', name: '张三' }]));
    const options = useCustomerOptions();
    await options.load();
    options.select('c1');

    harness.call.mockResolvedValueOnce(page([{ id: 'c2', name: '李四' }]));
    await options.load('李');

    expect(options.options.value).toEqual([
      { label: '张三', value: 'c1' },
      { label: '李四', value: 'c2' },
    ]);
  });
});
