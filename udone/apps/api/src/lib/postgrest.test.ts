import { describe, expect, it } from 'vitest';
import { ilikePattern, inList, sanitizeKeyword } from './postgrest';

describe('inList', () => {
  it('encodes each value so a comma inside an id cannot break the expression', () => {
    // PostgREST 把 \`in.(...)\` 当作结构化查询解析：值里的逗号会多切出一个元素，
    // 括号会提前闭合列表。所以逐项编码，而不是拼完再编码一次。
    expect(inList(['a', 'b c', 'd,e', 'f(1)'])).toBe('in.(a,b%20c,d%2Ce,f(1))');
  });

  it('produces an empty list for no values', () => {
    expect(inList([])).toBe('in.()');
  });

  it('keeps an already-simple id untouched', () => {
    expect(inList(['0f1e2d3c-0000-4000-8000-000000000001'])).toBe(
      'in.(0f1e2d3c-0000-4000-8000-000000000001)',
    );
  });
});

describe('sanitizeKeyword', () => {
  it('replaces every PostgREST structural character with a space', () => {
    // 逗号分层、括号分组、\`*\` 通配、\`%\` 与 \`\\\\\` 是 LIKE 的转义字符。
    // 留着任何一个，用户输入都能改变查询形状而不只是让匹配落空。
    expect(sanitizeKeyword('  name,(x)*%\\\\y  ')).toBe('name x y');
  });

  it('collapses runs of whitespace and trims the edges', () => {
    expect(sanitizeKeyword('  北京\t\n  五日游  ')).toBe('北京 五日游');
  });

  it('reduces a wildcard-only keyword to the empty string', () => {
    // 清洗后为空说明「这次搜索没有关键词」，调用方据此不加 ilike 过滤，
    // 而不是拿一个 \`**\` 去匹配全部。
    expect(sanitizeKeyword('*')).toBe('');
    expect(sanitizeKeyword(' ,( ) ')).toBe('');
  });
});

describe('ilikePattern', () => {
  it('wraps the keyword in the contains wildcards', () => {
    expect(ilikePattern('beijing')).toBe('*beijing*');
  });

  it('is applied after sanitisation, so the shape stays a single contains match', () => {
    expect(ilikePattern(sanitizeKeyword('a*b,(c)'))).toBe('*a b c*');
  });
});
