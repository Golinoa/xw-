import { flushPromises, mount } from '@vue/test-utils';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 余额页「账号列」的真数据链路。
 *
 * 这一页过去渲染的是常量占位（ACCOUNT_NUMBER_PLACEHOLDER），弹窗里的账号输入框还是
 * :disabled —— 因为契约里没有账号字段。现在字段通了，这里盯的是页面这一端：
 *   1. 行里显示接口返回的账号，没有账号才显示「-」；
 *   2. 弹窗输入框可编辑，保存请求体里带 accountNumber / bankName / accountHolder；
 *   3. 保存后重新拉一次列表（列表显示的是库里的值，不是本地副本）。
 */

const hoisted = vi.hoisted(() => ({
  call: vi.fn(),
  role: 'admin' as string,
}));

vi.mock('#/store', () => ({
  useAuthStore: () => ({
    api: { call: hoisted.call },
    currentOrganization: { role: hoisted.role },
  }),
}));

vi.mock('#/locales', () => ({
  $t: (key: string) => key,
}));

const balanceRow = {
  accountId: 'acc-ccb',
  accountName: '建设银行',
  accountNumber: '6222 0000 1111 2222',
  bankName: '中国建设银行深圳分行',
  accountHolder: '深圳某某旅行社有限公司',
  method: 'bank' as const,
  openingBalance: 1000,
  confirmedIn: 0,
  confirmedOut: 0,
  adjustments: 0,
  balance: 1000,
};

function emptyRow(accountName: string) {
  return {
    accountId: `acc-${accountName}`,
    accountName,
    accountNumber: null,
    bankName: null,
    accountHolder: null,
    method: 'bank' as const,
    openingBalance: 0,
    confirmedIn: 0,
    confirmedOut: 0,
    adjustments: 0,
    balance: 0,
  };
}

async function mountPage(items: unknown[]) {
  hoisted.call.mockReset();
  hoisted.call.mockImplementation(async (key: string) => {
    if (key === 'listAccountBalances') return { items: [...items] };
    return { accountId: 'acc-ccb', adjustmentId: null };
  });
  const pageModule = await import('./index.vue');
  const Page = pageModule.default;
  const wrapper = mount(Page);
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('余额页的账号列', () => {
  it('显示接口返回的真账号，空账号才显示 -', { timeout: 30_000 }, async () => {
    const wrapper = await mountPage([balanceRow, emptyRow('招商银行')]);

    const cells = wrapper.findAll('[data-testid="balances-account-number-cell"]');
    const texts = cells.map((cell) => cell.text());
    expect(texts).toContain('6222 0000 1111 2222');
    expect(texts).toContain('-');
    // 没有任何占位常量被写进 DOM（真数据在，就不该出现统一的假值）
    expect(wrapper.html()).not.toContain('accountNumberGap');
  });
});

describe('设置账户信息弹窗', () => {
  it(
    '账号输入框可编辑，保存请求体带三项身份字段',
    { timeout: 30_000 },
    async () => {
      const wrapper = await mountPage([balanceRow]);

      // 目录里 17 行，前几行（招商银行）还没有账户；这里要开的是「建设银行」这一行
      const rows = wrapper.findAll('[data-testid="balances-row"]');
      const target = rows.find((row) => row.text().includes('建设银行'));
      expect(target).toBeTruthy();
      await target!.find('[data-testid="balances-set"]').trigger('click');
      await flushPromises();

    const numberInput = document.querySelector<HTMLInputElement>(
      '[data-testid="balances-account-number"] input, input[data-testid="balances-account-number"]',
    );
    expect(numberInput).not.toBeNull();
    // 可编辑：打开弹窗时既不是 disabled，初值也是行上的真账号
    expect(numberInput!.disabled).toBe(false);
    expect(numberInput!.value).toBe('6222 0000 1111 2222');

    const bankInput = document.querySelector<HTMLInputElement>(
      '[data-testid="balances-bank-name"] input, input[data-testid="balances-bank-name"]',
    );
    const holderInput = document.querySelector<HTMLInputElement>(
      '[data-testid="balances-account-holder"] input, input[data-testid="balances-account-holder"]',
    );
    expect(bankInput).not.toBeNull();
    expect(holderInput).not.toBeNull();

    const setValue = async (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flushPromises();
    };
    await setValue(bankInput!, '中国建设银行深圳福田支行');
    await setValue(holderInput!, '深圳某某国际旅行社有限公司');

    const okButton = document.querySelector<HTMLButtonElement>(
      '.ant-modal-footer .ant-btn-primary',
    );
    expect(okButton).not.toBeNull();
    okButton!.click();
    await flushPromises();
    await flushPromises();

    const adjustCall = hoisted.call.mock.calls.find(
      (call) => call[0] === 'adjustAccountBalance',
    );
    expect(adjustCall).toBeTruthy();
    expect(adjustCall?.[1]).toMatchObject({
      body: {
        accountId: 'acc-ccb',
        bankName: '中国建设银行深圳福田支行',
        accountHolder: '深圳某某国际旅行社有限公司',
      },
    });
    // 期初没改，就不该带 amount（否则会平白多一条调账流水）
    expect(adjustCall?.[1].body).not.toHaveProperty('amount');
    // 保存后回读列表
    const listCalls = hoisted.call.mock.calls.filter(
      (call) => call[0] === 'listAccountBalances',
    );
    expect(listCalls.length).toBeGreaterThanOrEqual(2);
    },
  );

  it('目录里还没有账户时，填了账号就一次性建账户', async () => {
    const wrapper = await mountPage([balanceRow]);

    const setButtons = wrapper.findAll('[data-testid="balances-set"]');
    // 建行为「招商银行」的账户（无账户行）
    const rows = wrapper.findAll('[data-testid="balances-row"]');
    const target = rows.find((row) => row.text().includes('招商银行'));
    expect(target).toBeTruthy();
    await target!.find('[data-testid="balances-set"]').trigger('click');
    await flushPromises();
    expect(setButtons.length).toBeGreaterThan(0);

    const numberInput = document.querySelector<HTMLInputElement>(
      '[data-testid="balances-account-number"] input, input[data-testid="balances-account-number"]',
    );
    numberInput!.value = '6228 8888 8888 8888';
    numberInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();

    document
      .querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary')!
      .click();
    await flushPromises();
    await flushPromises();

    const createCall = hoisted.call.mock.calls.find(
      (call) => call[0] === 'createFundAccount',
    );
    expect(createCall).toBeTruthy();
    expect(createCall?.[1]).toMatchObject({
      body: {
        accountNumber: '6228 8888 8888 8888',
        method: 'bank',
        name: '招商银行',
        openingBalance: 0,
      },
    });
    expect(createCall?.[1].body).toHaveProperty('bankName');
    expect(createCall?.[1].body).toHaveProperty('accountHolder');
  });
});
