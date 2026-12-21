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
 * 请求函数：参数 → 端点 → 类型化响应；不处理提示/跳转。
 */
import type {
  FeatureCreateInput,
  FeatureDefinition,
  FeatureListQuery,
  FeaturePage,
  FeatureUpdateInput,
  PackageCreateInput,
  PackageCreateResult,
  PackageDetail,
  PackageEntity,
  PackageListQuery,
  PackagePage,
  PackagePriceVersionList,
  PackagePriceVersionRef,
  PackageStatus,
  PackageTransitionInput,
  PackageUpdateInput,
  ProductCreateInput,
  ProductListItem,
  ProductListQuery,
  ProductPage,
  ProductUpdateInput,
} from './types';

import { CATALOG_ENDPOINTS, requestClient } from './endpoints';

export async function fetchProducts(
  query: ProductListQuery = {},
): Promise<ProductPage> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchProducts } = await import('./mock');
    return mockFetchProducts(query);
  }
  return requestClient.get<ProductPage>(CATALOG_ENDPOINTS.products, {
    params: query,
  });
}

/** 新建产品。409 `CONFLICT` = `code` 重复（契约 §5.3）。 */
export async function createProduct(
  body: ProductCreateInput,
): Promise<{ product: ProductListItem }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateProduct } = await import('./mock');
    return mockCreateProduct(body);
  }
  return requestClient.post<{ product: ProductListItem }>(
    CATALOG_ENDPOINTS.products,
    body,
  );
}

/** 编辑产品。409 `OBJECT_REFERENCED` = 停用仍被草拟合同引用。 */
export async function updateProduct(
  productId: string,
  body: ProductUpdateInput,
): Promise<{ product: ProductListItem }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockUpdateProduct } = await import('./mock');
    return mockUpdateProduct(productId, body);
  }
  return requestClient.request<{ product: ProductListItem }>(
    CATALOG_ENDPOINTS.product(productId),
    { data: body, method: 'PATCH' },
  );
}

export async function fetchPackages(
  query: PackageListQuery = {},
): Promise<PackagePage> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchPackages } = await import('./mock');
    return mockFetchPackages(query);
  }
  return requestClient.get<PackagePage>(CATALOG_ENDPOINTS.packages, {
    params: query,
  });
}

/** 新建套餐（同时产生第 1 个价格版本），400 = 销售方式未开放。 */
export async function createPackage(
  body: PackageCreateInput,
): Promise<PackageCreateResult> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreatePackage } = await import('./mock');
    return mockCreatePackage(body);
  }
  return requestClient.post<PackageCreateResult>(
    CATALOG_ENDPOINTS.packages,
    body,
  );
}

export async function fetchPackage(packageId: string): Promise<PackageDetail> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchPackage } = await import('./mock');
    return mockFetchPackage(packageId);
  }
  return requestClient.get<PackageDetail>(CATALOG_ENDPOINTS.package(packageId));
}

export async function updatePackage(
  packageId: string,
  body: PackageUpdateInput,
): Promise<{ package: PackageEntity }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockUpdatePackage } = await import('./mock');
    return mockUpdatePackage(packageId, body);
  }
  return requestClient.request<{ package: PackageEntity }>(
    CATALOG_ENDPOINTS.package(packageId),
    { data: body, method: 'PATCH' },
  );
}

/** 新增价格版本（只影响新合同，不动历史快照）。409 `CONFLICT` = 版本号冲突。 */
export async function createPackagePriceVersion(
  packageId: string,
  body: {
    currency: string;
    effectiveFrom: string;
    price: number;
    termMonths?: number;
  },
): Promise<{ priceVersion: PackagePriceVersionRef }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreatePackagePriceVersion } = await import('./mock');
    return mockCreatePackagePriceVersion(packageId, body);
  }
  return requestClient.post<{ priceVersion: PackagePriceVersionRef }>(
    CATALOG_ENDPOINTS.packagePriceVersions(packageId),
    body,
  );
}

/** 价格版本历史（只读；仅 INSERT 的表，不存在修改入口）。 */
export async function fetchPackagePriceVersions(
  packageId: string,
): Promise<PackagePriceVersionList> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchPackagePriceVersions } = await import('./mock');
    return mockFetchPackagePriceVersions(packageId);
  }
  return requestClient.get<PackagePriceVersionList>(
    CATALOG_ENDPOINTS.packagePriceVersions(packageId),
  );
}

/** 套餐启停。409 `OBJECT_REFERENCED` = 仍被草拟/审核中合同引用。 */
export async function transitionPackage(
  packageId: string,
  body: PackageTransitionInput,
): Promise<{ package: { status: PackageStatus } }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockTransitionPackage } = await import('./mock');
    return mockTransitionPackage(packageId, body);
  }
  return requestClient.post<{ package: { status: PackageStatus } }>(
    CATALOG_ENDPOINTS.packageTransition(packageId),
    body,
  );
}

export async function fetchFeatures(
  query: FeatureListQuery = {},
): Promise<FeaturePage> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockFetchFeatures } = await import('./mock');
    return mockFetchFeatures(query);
  }
  return requestClient.get<FeaturePage>(CATALOG_ENDPOINTS.features, {
    params: query,
  });
}

/** 新建功能键。409 `CONFLICT` = `featureKey` 已存在。 */
export async function createFeature(
  body: FeatureCreateInput,
): Promise<{ feature: FeatureDefinition }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockCreateFeature } = await import('./mock');
    return mockCreateFeature(body);
  }
  return requestClient.post<{ feature: FeatureDefinition }>(
    CATALOG_ENDPOINTS.features,
    body,
  );
}

/** 编辑功能键（`featureKey`/`valueType` 不可改，契约 §3.2）。 */
export async function updateFeature(
  featureKey: string,
  body: FeatureUpdateInput,
): Promise<{ feature: FeatureDefinition }> {
  if (import.meta.env.VITE_OPS_MOCK === 'true') {
    const { mockUpdateFeature } = await import('./mock');
    return mockUpdateFeature(featureKey, body);
  }
  return requestClient.request<{ feature: FeatureDefinition }>(
    CATALOG_ENDPOINTS.feature(featureKey),
    { data: body, method: 'PATCH' },
  );
}
