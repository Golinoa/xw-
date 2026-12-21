/**
 * 产品、套餐、价格版本与功能键（catalog 域）API 客户端。
 *
 * 契约真源：`Docs/ops-api-contract.md` §5.3（端点）、§3.2（数据模型与规则）。
 *
 * 关键不变量（前端只遵守、不重算）：
 * - 价格版本**只增不改**（`ops.package_price_versions` 仅 INSERT），页面不提供
 *   「编辑历史价格」入口；改价 = 新增版本，只影响新合同 [PRD §6.3]；
 * - 套餐编辑不回写已生效合同、订阅与授权快照；
 * - `featureKey` 不可变，`valueType` 被快照引用后不可改。
 *
 * 类型与常量（字段逐字对齐契约）。
 */
/** 销售方式，契约 §3.2（`saas` / `private`）。 */
export type SalesMode = 'private' | 'saas';

/** 产品生命周期状态，契约 §3.2 `products.lifecycle_status`。 */
export type ProductLifecycleStatus = 'active' | 'draft' | 'retired';

/** 计费类型，契约 §3.2 `packages.billing_type`（PRD 三种可配置条目类型）。 */
export type PackageBillingType = 'fixed_term' | 'one_time' | 'periodic';

/**
 * 套餐状态。
 *
 * [推导] 契约 §3.2 未枚举 `packages.status` 取值，只出现 `retired`（§3.2 规则、
 * §6.4 `PACKAGE_RETIRED`）与 `POST /packages/{id}/transition` 的
 * `activate`/`retire`；此处按状态机反推为 `draft`/`active`/`retired`，
 * 已在 `README.md` 登记为待后端确认项。
 */
export type PackageStatus = 'active' | 'draft' | 'retired';

/** 权益适用部署范围，契约 §3.2 `package_features.applies_to`。 */
export type FeatureAppliesTo = 'both' | 'private_instance' | 'saas_tenant';

/** 功能键值类型，契约 §3.2 `feature_definitions.value_type`。 */
export type FeatureValueType = 'boolean' | 'quota' | 'term';

export interface PagedQuery {
  page?: number;
  pageSize?: number;
  sort?: string;
  order?: 'asc' | 'desc';
}

/** 分页 `pageSize` 白名单与默认值，契约 §2.4（`listQuerySchema`）。 */
export const OPS_PAGE_SIZE_OPTIONS = [10, 15, 20, 30, 50, 100] as const;
export const OPS_DEFAULT_PAGE_SIZE = 15;

export interface ProductSalesMode {
  mode: SalesMode;
  isEnabled: boolean;
}

/**
 * 产品列表条目，契约 §5.3 `GET /products`。
 *
 * `description`/`version` 为客户端展示与乐观锁所需，契约条目未列全：
 * 契约没有「产品详情」端点，`PATCH /products/{id}` 又要求回传 `version`，
 * 因此列表必须下发这两个字段。已登记为待后端确认（README）。
 */
export interface ProductListItem {
  id: string;
  code: string;
  name: string;
  description: null | string;
  lifecycleStatus: ProductLifecycleStatus;
  salesModes: ProductSalesMode[];
  packageCount: number;
  version: number;
}

export interface ProductListQuery extends PagedQuery {
  keyword?: string;
  lifecycleStatus?: ProductLifecycleStatus;
  salesMode?: SalesMode;
}

export interface ProductPage {
  items: ProductListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ProductCreateInput {
  code: string;
  name: string;
  description?: string;
  salesModes: ProductSalesMode[];
}

export interface ProductUpdateInput {
  name?: string;
  description?: string;
  lifecycleStatus?: ProductLifecycleStatus;
  salesModes?: ProductSalesMode[];
  version: number;
}

/** 套餐列表条目，契约 §5.3 `GET /packages`（`price` 为当前价格版本的挂牌价）。 */
export interface PackageListItem {
  id: string;
  productId: string;
  internalName: string;
  customerName: string;
  salesMode: SalesMode;
  billingType: PackageBillingType;
  price: number;
  currency: string;
  status: PackageStatus;
  effectiveFrom: null | string;
}

export interface PackageListQuery extends PagedQuery {
  productId?: string;
  salesMode?: SalesMode;
  status?: PackageStatus;
  keyword?: string;
}

export interface PackagePage {
  items: PackageListItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 套餐聚合（契约 §3.2 `ops.packages` 的对外可见列）。 */
export interface PackageEntity {
  id: string;
  productId: string;
  internalName: string;
  customerName: string;
  salesMode: SalesMode;
  billingType: PackageBillingType;
  defaultTermMonths: null | number;
  currency: string;
  listPrice: number;
  status: PackageStatus;
  effectiveFrom: null | string;
  effectiveTo: null | string;
  currentPriceVersionId: null | string;
  version: number;
}

/** 套餐权益行，契约 §3.2 `ops.package_features`。 */
export interface PackageFeature {
  featureKey: string;
  displayName: string;
  enabled: boolean;
  quota: null | number;
  termMonths: null | number;
  appliesTo: FeatureAppliesTo;
}

/** 价格版本，契约 §5.3 `GET /packages/{id}/price-versions` 的 `items[]`（只读历史）。 */
export interface PackagePriceVersion {
  /**
   * 价格版本 ID。
   *
   * 契约 §5.3 的 `items[]` 只列了 `versionNo`，但 `POST /contracts` 的条目入参
   * 需要 `priceVersionId`；缺 `id` 时前端只能用 `versionNo` 兜底。
   * 已在 `README.md` 登记为待后端确认项。
   */
  id?: string;
  versionNo: number;
  price: number;
  currency: string;
  termMonths: null | number;
  effectiveFrom: string;
  createdBy: null | string;
  createdAt: null | string;
}

/** 当前价格版本（`GET /packages/{id}` 的 `currentPriceVersion`），带 `id` 供合同条目引用。 */
export interface PackagePriceVersionRef extends PackagePriceVersion {
  id: string;
}

/** 套餐详情，契约 §5.3 `GET /packages/{packageId}`。 */
export interface PackageDetail {
  package: PackageEntity;
  features: PackageFeature[];
  currentPriceVersion: null | PackagePriceVersionRef;
}

export interface PackagePriceVersionList {
  items: PackagePriceVersion[];
}

export interface PackageFeatureInput {
  featureKey: string;
  enabled: boolean;
  quota?: null | number;
  termMonths?: null | number;
  appliesTo: FeatureAppliesTo;
}

export interface PackageCreateInput {
  productId: string;
  internalName: string;
  customerName: string;
  salesMode: SalesMode;
  billingType: PackageBillingType;
  defaultTermMonths?: number;
  currency: string;
  listPrice: number;
  features: PackageFeatureInput[];
  effectiveFrom: string;
}

export interface PackageUpdateInput {
  internalName?: string;
  customerName?: string;
  features?: PackageFeatureInput[];
  version: number;
}

export interface PackageCreateResult {
  package: PackageEntity;
  priceVersion: PackagePriceVersionRef;
}

export interface PackageTransitionInput {
  action: 'activate' | 'retire';
  reason: string;
}

/** 功能键定义，契约 §5.3 `GET /features`。 */
export interface FeatureDefinition {
  featureKey: string;
  displayName: string;
  valueType: FeatureValueType;
  unit: null | string;
  description: null | string;
  isActive: boolean;
  usageCount: number;
}

export interface FeatureListQuery extends PagedQuery {
  isActive?: boolean;
  keyword?: string;
}

export interface FeaturePage {
  items: FeatureDefinition[];
  total: number;
  page: number;
  pageSize: number;
}

export interface FeatureCreateInput {
  featureKey: string;
  displayName: string;
  valueType: FeatureValueType;
  unit?: string;
  description?: string;
}

export interface FeatureUpdateInput {
  displayName?: string;
  unit?: string;
  description?: string;
  isActive?: boolean;
}
