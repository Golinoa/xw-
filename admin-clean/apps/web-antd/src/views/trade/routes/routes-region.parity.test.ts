import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 线路表单「所属地区」接地区主数据的静态验收（证据：/api/regions + 目标站 regions 页）。
 * 与 regions.parity.test.ts 同口径：只断言源码片段，不渲染组件。
 */
function locate(relative: string): string {
  const candidates = [resolve(process.cwd(), relative), resolve(process.cwd(), 'apps/web-antd', relative)];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf8');
      return candidate;
    } catch {
      continue;
    }
  }
  throw new Error('missing source: ' + relative);
}

const modal = readFileSync(locate('src/views/trade/routes/route-form-modal.vue'), 'utf8');
const page = readFileSync(locate('src/views/trade/routes/index.vue'), 'utf8');
const zh = JSON.parse(
  readFileSync(locate('src/locales/langs/zh-CN/shell.json'), 'utf8'),
) as { tourRoutes: Record<string, string> };
const en = JSON.parse(
  readFileSync(locate('src/locales/langs/en-US/shell.json'), 'utf8'),
) as { tourRoutes: Record<string, string> };

describe('线路表单所属地区接 /api/regions', () => {
  it('弹窗表单从 listRegions 取候选，可手输', () => {
    expect(modal).toContain("api.call('listRegions'");
    expect(modal).toContain('AutoComplete');
    expect(modal).toContain('regionNameChoices');
    expect(modal).not.toContain('<Input v-model:value="form.region"');
  });

  it('手输的新地区保存时先建地区，再存线路', () => {
    expect(modal).toContain("api.call('createRegion'");
    expect(modal).toContain('ensureRegion');
    expect(modal.indexOf('await ensureRegion(')).toBeLessThan(modal.indexOf("api.call('createRoute'"));
  });

  it('列表页地区筛选同时认主数据名与历史自由文本', () => {
    expect(page).toContain("api.call('listRegions'");
    expect(page).toContain('regionNameChoices');
    expect(page).toContain('routes-region-options');
  });

  it('提示文案中英同步存在', () => {
    for (const key of ['formRegionPlaceholder', 'regionFromMaster']) {
      expect(Object.keys(zh.tourRoutes)).toContain(key);
      expect(Object.keys(en.tourRoutes)).toContain(key);
    }
  });
});
