import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TOURIST_CSV_COLUMNS,
  TOURIST_CSV_TEMPLATE,
  TOURIST_IMPORT_MAX_ROWS,
  parseTouristCsv,
} from './tourist-csv';

/** 解析器的边角：空文件、列头不对、CR 换行、未闭合引号、超行数、逐字段上限。 */
const HEADER = '姓名,手机,证件类型,证件号,成人/儿童,年龄,性别,备注';
const line = (...cells: string[]) => cells.join(',');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseTouristCsv file level guards', () => {
  it('rejects a file that is only whitespace', () => {
    expect(parseTouristCsv('   \r\n  ')).toEqual({
      rows: [],
      totalRows: 0,
      errors: [{ line: 1, message: '文件是空的' }],
    });
  });

  it('rejects a header with the wrong number of columns', () => {
    const result = parseTouristCsv('姓名,手机\r\n' + line('张三', '13800000101'));
    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      {
        line: 1,
        message: `列头应为 ${TOURIST_CSV_COLUMNS.length} 列（${TOURIST_CSV_COLUMNS.join(',')}），实际 2 列`,
      },
    ]);
  });

  it('reports an unterminated quote with line 1', () => {
    const result = parseTouristCsv(HEADER + '\r\n' + '张三,13800000101,身份证,,成人,,男,"甲');
    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([{ line: 1, message: '文件中存在没有闭合的引号' }]);
  });

  it('accepts CR-only line endings', () => {
    const result = parseTouristCsv(
      [HEADER, line('张三', '13800000101', '身份证', '', '成人', '30', '男', '')].join('\r'),
    );
    expect(result.errors).toEqual([]);
    expect(result.totalRows).toBe(1);
    expect(result.rows).toEqual([
      {
        line: 2,
        name: '张三',
        phone: '13800000101',
        documentType: 'id_card',
        personType: 'adult',
        age: 30,
        gender: 'male',
      },
    ]);
  });

  it('stops at the row cap instead of validating the tail', () => {
    const rows = Array.from({ length: TOURIST_IMPORT_MAX_ROWS + 1 }, (_, index) =>
      line(`游客${index + 1}`, '', '', '', '成人', '', '男', ''),
    );
    const result = parseTouristCsv([HEADER, ...rows].join('\r\n'));
    expect(result.rows).toEqual([]);
    expect(result.totalRows).toBe(TOURIST_IMPORT_MAX_ROWS + 1);
    expect(result.errors).toEqual([
      {
        line: TOURIST_IMPORT_MAX_ROWS + 2,
        message: `单次最多导入 ${TOURIST_IMPORT_MAX_ROWS} 行，请拆分成多个文件`,
      },
    ]);
  });
});

describe('parseTouristCsv per column limits', () => {
  it('collects every field level problem of one line into a single message', () => {
    const result = parseTouristCsv(
      HEADER +
        '\r\n' +
        line('', '13800000101', '身份证', 'x'.repeat(41), '成人', '30', '男', '备'.repeat(501)),
    );
    expect(result.rows).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toEqual({
      line: 2,
      message: ['姓名不能为空', '备注不能超过 500 个字', '证件号不能超过 40 个字符'].join('；'),
    });
  });

  it('rejects a name longer than 50 characters and a phone longer than 20', () => {
    const result = parseTouristCsv(
      HEADER + '\r\n' + line('名'.repeat(51), '1'.repeat(21), '', '', '成人', '', '男', ''),
    );
    expect(result.errors).toEqual([
      { line: 2, message: ['姓名不能超过 50 个字', '手机不能超过 20 个字符'].join('；') },
    ]);
  });

  it('rejects an unknown gender label', () => {
    const result = parseTouristCsv(
      HEADER + '\r\n' + line('张三', '', '', '', '成人', '', '男性', ''),
    );
    expect(result.errors).toEqual([
      { line: 2, message: '性别「男性」无法识别，只能填：男/女/未知' },
    ]);
  });

  it('rejects a document number without a document type', () => {
    const result = parseTouristCsv(
      HEADER + '\r\n' + line('张三', '', '', '110101199001011234', '成人', '', '男', ''),
    );
    expect(result.errors).toEqual([{ line: 2, message: '填了证件号就必须填证件类型' }]);
  });

  it('rejects an unknown document type label', () => {
    const result = parseTouristCsv(
      HEADER + '\r\n' + line('张三', '', '驾照', '', '成人', '', '男', ''),
    );
    expect(result.errors).toEqual([
      {
        line: 2,
        message: '证件类型「驾照」无法识别，只能是：身份证/护照/港澳通行证/台胞证',
      },
    ]);
  });

  it('rejects an empty person type, a non integer age and an age above 150', () => {
    const emptyPersonType = parseTouristCsv(
      HEADER + '\r\n' + line('张三', '', '', '', '', '', '男', ''),
    );
    expect(emptyPersonType.errors).toEqual([{ line: 2, message: '成人/儿童 不能为空' }]);
    const badAge = parseTouristCsv(
      HEADER + '\r\n' + line('张三', '', '', '', '成人', '三十', '男', ''),
    );
    expect(badAge.errors).toEqual([{ line: 2, message: '年龄「三十」不是整数' }]);
    const oldAge = parseTouristCsv(
      HEADER + '\r\n' + line('张三', '', '', '', '成人', '151', '男', ''),
    );
    expect(oldAge.errors).toEqual([{ line: 2, message: '年龄「151」超出 0–150' }]);
  });

  it('skips rows whose cells are all empty and keeps the line numbers of the rest', () => {
    const result = parseTouristCsv(
      [
        HEADER,
        line('', '', '', '', '', '', '', ''),
        line('李四', '', '', '', '儿童', '', '', ''),
      ].join('\r\n'),
    );
    expect(result.totalRows).toBe(1);
    expect(result.rows).toEqual([
      { line: 3, name: '李四', personType: 'child', gender: 'unknown' },
    ]);
    expect(TOURIST_CSV_TEMPLATE.split(/\r?\n/)[0]).toContain('姓名');
  });
});
