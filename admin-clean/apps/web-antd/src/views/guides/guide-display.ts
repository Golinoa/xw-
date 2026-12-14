import type {
  CreateGuideRequest,
  Guide,
  GuideStatus,
  UpdateGuideRequest,
} from '@erp/contracts';

import { GUIDE_STATUSES } from '@erp/contracts';

/**
 * 「导游管理」抽屉的纯逻辑：表单值 → 契约请求体、查询串、状态文案。
 *
 * 契约要点（udone/packages/contracts/src/guides.ts）：
 * - createGuideRequest：name 1..60 必填；phone ≤32、idCardMasked ≤64、remark ≤1000 都可空；
 *   languages 最多 10 个，每个 ≤20 字。
 * - updateGuideRequest：全部可选，但至少要有一项；可空字段沿用「undefined = 不修改，
 *   null = 清空」，所以清空手机号要发 null 而不是空串（空串过不了 min(1)）。
 * - guideListQuery：分页 + sort ∈ {createdAt,name,updatedAt} + keyword ≤100 + status。
 *
 * 证件号只存掩码：页面提示也写明不要录完整证件号，这里不做任何还原或补全。
 */

export const GUIDE_STATUS_LABEL_KEYS: Record<GuideStatus, string> = {
  active: 'business-resources.guides.statusActive',
  inactive: 'business-resources.guides.statusInactive',
};

export const GUIDE_STATUS_TAG_COLORS: Record<GuideStatus, string> = {
  active: 'green',
  inactive: 'default',
};

/** 导游按名字排最直观；契约白名单里有 name。 */
export const GUIDE_SORT_FIELD = 'name' as const;
export const GUIDE_PAGE_SIZES: readonly number[] = [15, 10, 20, 30, 50, 100];

/** 契约上限：phone 32、idCardMasked 64、remark 1000、languages 10 项 × 20 字、name 60。 */
export const GUIDE_LIMITS = {
  idCardMasked: 64,
  languages: 10,
  languageLength: 20,
  name: 60,
  phone: 32,
  remark: 1000,
} as const;

export const GUIDE_ERROR_KEYS = {
  name: 'business-resources.guides.nameRequired',
  phone: 'business-resources.guides.phoneTooLong',
} as const;

/** 表单里多行/逗号分隔都先当字符串收，提交前再归一成数组。 */
export interface GuideFormValues {
  idCardMasked: string;
  languages: string;
  name: string;
  phone: string;
  remark: string;
  status: GuideStatus;
}

export const EMPTY_GUIDE_FORM: GuideFormValues = {
  idCardMasked: '',
  languages: '',
  name: '',
  phone: '',
  remark: '',
  status: 'active',
};

export function formFromGuide(guide: Guide): GuideFormValues {
  return {
    idCardMasked: guide.idCardMasked ?? '',
    languages: (guide.languages ?? []).join(','),
    name: guide.name,
    phone: guide.phone ?? '',
    remark: guide.remark ?? '',
    status: guide.status,
  };
}

/** 「中文, English」→ ['中文','English']：中英文逗号、顿号、分号都认，去空去重，最多 10 个。 */
export function parseLanguages(input: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const piece of input.split(/[,，、;；]+/)) {
    const value = piece.trim().slice(0, GUIDE_LIMITS.languageLength);
    if (value === '' || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= GUIDE_LIMITS.languages) break;
  }
  return result;
}

export function formatLanguages(languages: readonly string[] | undefined): string {
  return (languages ?? []).join('、');
}

export interface GuideFormErrors {
  name?: string;
  phone?: string;
}

export function validateGuideForm(values: GuideFormValues): GuideFormErrors {
  const errors: GuideFormErrors = {};
  const name = values.name.trim();
  if (name === '' || name.length > GUIDE_LIMITS.name) errors.name = GUIDE_ERROR_KEYS.name;
  if (values.phone.trim().length > GUIDE_LIMITS.phone) errors.phone = GUIDE_ERROR_KEYS.phone;
  return errors;
}

function optionalText(value: string, max: number): string | undefined {
  const trimmed = value.trim().slice(0, max);
  return trimmed === '' ? undefined : trimmed;
}

export function toCreateGuideBody(values: GuideFormValues): CreateGuideRequest {
  const languages = parseLanguages(values.languages);
  return {
    name: values.name.trim().slice(0, GUIDE_LIMITS.name),
    ...(optionalText(values.phone, GUIDE_LIMITS.phone) === undefined
      ? {}
      : { phone: optionalText(values.phone, GUIDE_LIMITS.phone) }),
    ...(optionalText(values.idCardMasked, GUIDE_LIMITS.idCardMasked) === undefined
      ? {}
      : { idCardMasked: optionalText(values.idCardMasked, GUIDE_LIMITS.idCardMasked) }),
    ...(languages.length === 0 ? {} : { languages }),
    ...(optionalText(values.remark, GUIDE_LIMITS.remark) === undefined
      ? {}
      : { remark: optionalText(values.remark, GUIDE_LIMITS.remark) }),
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

/**
 * 只发真正改过的字段：空 PATCH 会被服务端 400。
 * 返回 null 表示没改动，界面直接关弹窗，不发请求。
 */
export function toUpdateGuideBody(
  values: GuideFormValues,
  guide: Guide,
): null | UpdateGuideRequest {
  const body: UpdateGuideRequest = {};
  const name = values.name.trim().slice(0, GUIDE_LIMITS.name);
  if (name !== guide.name) body.name = name;

  if (values.status !== guide.status) body.status = values.status;

  const phone = optionalText(values.phone, GUIDE_LIMITS.phone);
  const originalPhone = guide.phone?.trim() ?? '';
  if (phone === undefined && originalPhone !== '') body.phone = null;
  else if (phone !== undefined && phone !== originalPhone) body.phone = phone;

  const idCard = optionalText(values.idCardMasked, GUIDE_LIMITS.idCardMasked);
  const originalIdCard = guide.idCardMasked?.trim() ?? '';
  if (idCard === undefined && originalIdCard !== '') body.idCardMasked = null;
  else if (idCard !== undefined && idCard !== originalIdCard) body.idCardMasked = idCard;

  const remark = optionalText(values.remark, GUIDE_LIMITS.remark);
  const originalRemark = guide.remark?.trim() ?? '';
  if (remark === undefined && originalRemark !== '') body.remark = null;
  else if (remark !== undefined && remark !== originalRemark) body.remark = remark;

  const languages = parseLanguages(values.languages);
  if (!sameList(languages, guide.languages ?? [])) body.languages = languages;

  return Object.values(body).some((field) => field !== undefined) ? body : null;
}

export type GuideStatusFilter = 'all' | GuideStatus;

export interface GuideQuery {
  keyword: string;
  page: number;
  pageSize: number;
  status: GuideStatusFilter;
}

function firstQuery(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    return typeof first === 'string' ? first : undefined;
  }
  return undefined;
}

function toPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function toPageSize(value: string | undefined): number {
  const parsed = Number(value);
  return GUIDE_PAGE_SIZES.includes(parsed) ? parsed : 15;
}

export function isGuideStatus(value: string): value is GuideStatus {
  return (GUIDE_STATUSES as readonly string[]).includes(value);
}

export function readGuideQuery(raw: Record<string, unknown>): GuideQuery {
  const statusValue = firstQuery(raw.status);
  return {
    keyword: (firstQuery(raw.keyword) ?? '').slice(0, 100),
    page: toPage(firstQuery(raw.page)),
    pageSize: toPageSize(firstQuery(raw.pageSize)),
    status: statusValue && isGuideStatus(statusValue) ? statusValue : 'all',
  };
}

export function guideQueryToRoute(query: GuideQuery): Record<string, string> {
  const result: Record<string, string> = {
    page: String(query.page),
    pageSize: String(query.pageSize),
  };
  if (query.keyword) result.keyword = query.keyword;
  if (query.status !== 'all') result.status = query.status;
  return result;
}

export function guideQueryToParams(query: GuideQuery): {
  keyword?: string;
  order: 'asc';
  page: number;
  pageSize: number;
  sort: typeof GUIDE_SORT_FIELD;
  status?: GuideStatus;
} {
  const keyword = query.keyword.trim();
  return {
    order: 'asc',
    page: query.page,
    pageSize: query.pageSize,
    sort: GUIDE_SORT_FIELD,
    ...(keyword === '' ? {} : { keyword }),
    ...(query.status === 'all' ? {} : { status: query.status }),
  };
}
