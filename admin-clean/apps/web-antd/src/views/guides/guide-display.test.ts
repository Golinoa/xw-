import type { Guide } from '@erp/contracts';

import { describe, expect, it } from 'vitest';

import {
  EMPTY_GUIDE_FORM,
  formatLanguages,
  formFromGuide,
  GUIDE_ERROR_KEYS,
  GUIDE_LIMITS,
  GUIDE_PAGE_SIZES,
  guideQueryToParams,
  guideQueryToRoute,
  isGuideStatus,
  parseLanguages,
  readGuideQuery,
  toCreateGuideBody,
  toUpdateGuideBody,
  validateGuideForm,
} from './guide-display';

function guide(overrides: Partial<Guide> = {}): Guide {
  return {
    createdAt: '2026-12-01T00:00:00.000Z',
    id: 'guide-1',
    languages: [],
    name: '李四',
    status: 'active',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('guide form values', () => {
  it('hydrates the form from an existing guide', () => {
    expect(
      formFromGuide(
        guide({
          idCardMasked: '3301**********1234',
          languages: ['中文', 'English'],
          phone: '13800000000',
          remark: '老带团',
          status: 'inactive',
        }),
      ),
    ).toEqual({
      idCardMasked: '3301**********1234',
      languages: '中文,English',
      name: '李四',
      phone: '13800000000',
      remark: '老带团',
      status: 'inactive',
    });
  });

  it('fills blanks for a missing guide', () => {
    expect(formFromGuide(guide())).toEqual({
      idCardMasked: '',
      languages: '',
      name: '李四',
      phone: '',
      remark: '',
      status: 'active',
    });
  });

  it('starts empty with an active status', () => {
    expect(EMPTY_GUIDE_FORM).toEqual({
      idCardMasked: '',
      languages: '',
      name: '',
      phone: '',
      remark: '',
      status: 'active',
    });
  });
});

describe('parseLanguages', () => {
  it('accepts ascii and full-width separators', () => {
    expect(parseLanguages('中文, English、粤语;闽南语，四川话')).toEqual([
      '中文',
      'English',
      '粤语',
      '闽南语',
      '四川话',
    ]);
  });

  it('trims, deduplicates and drops empties', () => {
    expect(parseLanguages(' 中文 , , 中文 ,,English ')).toEqual(['中文', 'English']);
  });

  it('caps each language at 20 characters', () => {
    expect(parseLanguages('a'.repeat(30))).toEqual(['a'.repeat(GUIDE_LIMITS.languageLength)]);
  });

  it('caps the list at 10 languages', () => {
    const input = Array.from({ length: 15 }, (_value, index) => `lang${index}`).join(',');
    expect(parseLanguages(input)).toHaveLength(GUIDE_LIMITS.languages);
  });

  it('returns an empty list for blank input', () => {
    expect(parseLanguages('   ')).toEqual([]);
  });

  it('joins languages for display', () => {
    expect(formatLanguages(['中文', 'English'])).toBe('中文、English');
    expect(formatLanguages(undefined)).toBe('');
  });
});

describe('validateGuideForm', () => {
  it('requires a name', () => {
    expect(validateGuideForm({ ...EMPTY_GUIDE_FORM })).toEqual({ name: GUIDE_ERROR_KEYS.name });
  });

  it('rejects a too long name', () => {
    const errors = validateGuideForm({
      ...EMPTY_GUIDE_FORM,
      name: 'x'.repeat(GUIDE_LIMITS.name + 1),
    });
    expect(errors.name).toBe(GUIDE_ERROR_KEYS.name);
  });

  it('rejects a too long phone', () => {
    const errors = validateGuideForm({
      ...EMPTY_GUIDE_FORM,
      name: '李四',
      phone: '1'.repeat(GUIDE_LIMITS.phone + 1),
    });
    expect(errors.phone).toBe(GUIDE_ERROR_KEYS.phone);
  });

  it('accepts a minimal guide', () => {
    expect(validateGuideForm({ ...EMPTY_GUIDE_FORM, name: '李四' })).toEqual({});
  });
});

describe('toCreateGuideBody', () => {
  it('omits every blank optional field', () => {
    expect(toCreateGuideBody({ ...EMPTY_GUIDE_FORM, name: ' 李四 ' })).toEqual({ name: '李四' });
  });

  it('keeps filled fields and parses languages', () => {
    expect(
      toCreateGuideBody({
        idCardMasked: ' 3301**********1234 ',
        languages: '中文, English',
        name: '李四',
        phone: '13800000000',
        remark: '老带团',
        status: 'active',
      }),
    ).toEqual({
      idCardMasked: '3301**********1234',
      languages: ['中文', 'English'],
      name: '李四',
      phone: '13800000000',
      remark: '老带团',
    });
  });

  it('never sends the status on create (contract has no status field)', () => {
    expect(toCreateGuideBody({ ...EMPTY_GUIDE_FORM, name: '李四', status: 'inactive' })).toEqual({
      name: '李四',
    });
  });
});

describe('toUpdateGuideBody', () => {
  it('returns null when nothing changed', () => {
    expect(toUpdateGuideBody(formFromGuide(guide()), guide())).toBeNull();
  });

  it('sends only the changed name', () => {
    expect(
      toUpdateGuideBody({ ...formFromGuide(guide()), name: '王五' }, guide()),
    ).toEqual({ name: '王五' });
  });

  it('sends null to clear a previously filled optional field', () => {
    const existing = guide({ phone: '13800000000' });
    expect(toUpdateGuideBody({ ...formFromGuide(existing), phone: '' }, existing)).toEqual({
      phone: null,
    });
  });

  it('sends the new value when an optional field changes', () => {
    const existing = guide({ phone: '13800000000' });
    expect(
      toUpdateGuideBody({ ...formFromGuide(existing), phone: '13900000000' }, existing),
    ).toEqual({ phone: '13900000000' });
  });

  it('toggles the status', () => {
    expect(toUpdateGuideBody({ ...formFromGuide(guide()), status: 'inactive' }, guide())).toEqual({
      status: 'inactive',
    });
  });

  it('sends the parsed language list when it changes', () => {
    const existing = guide({ languages: ['中文'] });
    expect(
      toUpdateGuideBody({ ...formFromGuide(existing), languages: '中文,English' }, existing),
    ).toEqual({ languages: ['中文', 'English'] });
  });

  it('clears languages with an empty list', () => {
    const existing = guide({ languages: ['中文'] });
    expect(toUpdateGuideBody({ ...formFromGuide(existing), languages: '' }, existing)).toEqual({
      languages: [],
    });
  });
});

describe('guide list query', () => {
  it('defaults to the first page sorted by name', () => {
    expect(readGuideQuery({})).toEqual({ keyword: '', page: 1, pageSize: 15, status: 'all' });
    expect(guideQueryToParams(readGuideQuery({}))).toEqual({
      order: 'asc',
      page: 1,
      pageSize: 15,
      sort: 'name',
    });
  });

  it('reads keyword, status and paging from the route', () => {
    expect(readGuideQuery({ keyword: '李', page: '2', pageSize: '50', status: 'inactive' })).toEqual(
      { keyword: '李', page: 2, pageSize: 50, status: 'inactive' },
    );
  });

  it('ignores malformed values', () => {
    expect(readGuideQuery({ page: '-1', pageSize: '7', status: 'gone' })).toEqual({
      keyword: '',
      page: 1,
      pageSize: 15,
      status: 'all',
    });
  });

  it('trims the keyword before sending and skips the all status', () => {
    const query = readGuideQuery({ keyword: ' 李 ' });
    expect(guideQueryToParams(query)).toEqual({
      keyword: '李',
      order: 'asc',
      page: 1,
      pageSize: 15,
      sort: 'name',
    });
  });

  it('serializes back to the route', () => {
    expect(guideQueryToRoute({ keyword: '李', page: 2, pageSize: 50, status: 'active' })).toEqual({
      keyword: '李',
      page: '2',
      pageSize: '50',
      status: 'active',
    });
    expect(guideQueryToRoute({ keyword: '', page: 1, pageSize: 15, status: 'all' })).toEqual({
      page: '1',
      pageSize: '15',
    });
  });

  it('recognizes contract statuses only', () => {
    expect(isGuideStatus('active')).toBe(true);
    expect(isGuideStatus('inactive')).toBe(true);
    expect(isGuideStatus('gone')).toBe(false);
  });

  it('keeps the server page sizes', () => {
    expect(GUIDE_PAGE_SIZES).toContain(15);
    expect(GUIDE_PAGE_SIZES).toContain(100);
  });
});
describe('guide 可空字段与查询串的数组形态', () => {
  it('清空证件号与备注时发 null', () => {
    const existing = guide({ idCardMasked: '3301**********1234', remark: '老带团' });
    expect(
      toUpdateGuideBody({ ...formFromGuide(existing), idCardMasked: '  ', remark: '' }, existing),
    ).toEqual({ idCardMasked: null, remark: null });
  });

  it('改动证件号与备注时发新值', () => {
    const existing = guide({ idCardMasked: '3301**********1234', remark: '老带团' });
    expect(
      toUpdateGuideBody(
        { ...formFromGuide(existing), idCardMasked: '3302**********5678', remark: '新备注' },
        existing,
      ),
    ).toEqual({ idCardMasked: '3302**********5678', remark: '新备注' });
  });

  it('语言列表相同时视为什么都没改', () => {
    const existing = guide({ languages: ['中文', 'English'] });
    expect(
      toUpdateGuideBody({ ...formFromGuide(existing), languages: '中文,English' }, existing),
    ).toBeNull();
  });

  it('原记录没有语言列表时按空列表比较', () => {
    const existing = guide({ languages: undefined });
    expect(formFromGuide(existing).languages).toBe('');
    expect(toUpdateGuideBody({ ...formFromGuide(existing), name: '王五' }, existing)).toEqual({
      name: '王五',
    });
  });

  it('语言列表不同时发解析并去重后的数组', () => {
    const existing = guide({ languages: ['中文'] });
    expect(
      toUpdateGuideBody(
        { ...formFromGuide(existing), languages: '中文,English,English' },
        existing,
      ),
    ).toEqual({ languages: ['中文', 'English'] });
  });

  it('readGuideQuery 对多值参数取第一个字符串', () => {
    expect(
      readGuideQuery({ keyword: ['李', '王'], page: ['3'], pageSize: ['50'], status: ['inactive'] }),
    ).toEqual({ keyword: '李', page: 3, pageSize: 50, status: 'inactive' });
  });

  it('readGuideQuery 数组首元素不是字符串时按缺省处理', () => {
    expect(readGuideQuery({ keyword: [null], page: [1], pageSize: [2], status: ['gone'] })).toEqual({
      keyword: '',
      page: 1,
      pageSize: 15,
      status: 'all',
    });
  });

  it('guideQueryToParams 带上契约状态码并丢掉空白关键字', () => {
    expect(guideQueryToParams({ keyword: '  ', page: 2, pageSize: 50, status: 'active' })).toEqual({
      order: 'asc',
      page: 2,
      pageSize: 50,
      status: 'active',
      sort: 'name',
    });
  });
});
