# 对象存储后端切换说明

存储后端由部署期环境变量 `STORAGE_BACKEND` 决定，运行时不改。**缺省 = `supabase`**，现有部署一行配置都不用动。

## 已有后端

| 值 | 说明 | 前端上传方式 |
|---|---|---|
| `supabase`（缺省） | Supabase Storage，`/storage/v1/object/sign/...` 服务端签 JWT | PUT |
| `qiniu` | 七牛私有空间，AK/SK 签 uptoken 与下载 URL | POST + form-data |

前端不看后端名，只看服务端返回的 `uploadMethod` / `uploadFields`，所以切换不需要改前端。

## 切到七牛要配什么

```
STORAGE_BACKEND=qiniu
QINIU_ACCESS_KEY=<七牛 AK>
QINIU_SECRET_KEY=<七牛 SK>
QINIU_BUCKET_MAP={"tenant-files":"udone-files","ops-contracts":"udone-contracts","ops-exports":"udone-exports"}
QINIU_DOWNLOAD_BASE=https://files.example.com
QINIU_UPLOAD_BASE=https://up.qiniup.com        # 可选，默认华东
```

- **三个逻辑桶必须全部映射**：`tenant-files`（附件/凭证/发票/供应商图片）、`ops-contracts`（合同附件）、`ops-exports`（导出文件）。少一个就显式报错，不会静默写进别的桶。
- `QINIU_DOWNLOAD_BASE` 是私有空间的对外域名（带协议头、不带尾斜杠），通常是绑定在私有空间上的自定义域名。

## 七牛侧准备

1. 建三个**私有**空间，名字与 `QINIU_BUCKET_MAP` 的值一致。
2. 给 `QINIU_DOWNLOAD_BASE` 配好域名（私有空间必须走签名 URL，不能用公开域名）。
3. 创建一对 AK/SK，只授予这三个空间的读写权限。

缺任何一项，相关端点返回 503 并在日志里点名缺哪个变量——不会生成点不开的死链。

## 切换步骤

1. 七牛侧建桶、配域名、拿 AK/SK。
2. 把老桶里的对象迁过去（key 不变，`org/<orgId>/<entityType>/<entityId>/<file>` 这套路径与后端无关）。
3. 在部署环境加上面 6 个变量，`STORAGE_BACKEND=qiniu`。
4. 发版。签名、上传、下载、HEAD、删除全部走新后端。

回退：删掉 `STORAGE_BACKEND` 或设回 `supabase`，同时恢复 Supabase 的 `OPS_STORAGE_PUBLIC_URL` 与 `SUPABASE_SERVICE_ROLE_KEY`。数据库不变。

## 边界

- 逻辑桶名、对象 key、数据库表与 RLS 都与后端无关，切换不需要迁移。
- 后端是部署期配置，不支持按请求路由或热切换。
- 七牛 `headObject` / `deleteObject` 走 `rs.qiniu.com` 管理 API（QBox Auth）；上传走 `up.qiniup.com` form-data；下载 URL 由服务端本地签名。
- 签名 URL 有效期统一 5 分钟（与 Supabase 一致）。
