// 确保线上 Supabase Storage 里存在三个私有桶。
//
// 为什么需要它：桶是「手工在建」的，迁移只建表不建桶，所以线上一直是三缺三——
// 表现不是「上传失败」，而是签发上传 URL 时 storage 报 403，接口回
// 503 Object storage is unavailable，看着像凭据问题，其实少的是桶本身。
//
// 幂等：已存在的跳过，只创建缺的。不删、不改已有桶的策略与限额。
//
// 用法：
//   node scripts/db/ensure-storage-buckets.mjs           # 只列出，不创建
//   node scripts/db/ensure-storage-buckets.mjs --apply   # 创建缺的桶
// 环境变量：PROJECT_REF（必填）、SUPABASE_SERVICE_ROLE_KEY（必填）、
//           SUPABASE_URL（可选，默认 https://<PROJECT_REF>.supabase.co）
const BUCKETS = [
  { id: 'ops-contracts', note: '运营合同' },
  { id: 'ops-exports', note: '运营导出' },
  { id: 'tenant-files', note: '租户附件（合同/凭证/行程）' },
];

// Supabase 免费与专业版默认单文件上限 50MB；本地替身同值（scripts/db/local-storage.mjs）。
const FILE_SIZE_LIMIT = 50 * 1024 * 1024;

function storageBase() {
  const url = process.env.SUPABASE_URL ?? `https://${process.env.PROJECT_REF}.supabase.co`;
  return `${url.replace(/\/+$/, '')}/storage/v1`;
}

function authHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('缺少 SUPABASE_SERVICE_ROLE_KEY');
  return { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' };
}

async function listBuckets() {
  const response = await fetch(`${storageBase()}/bucket`, { headers: authHeaders() });
  const text = await response.text();
  if (!response.ok) throw new Error(`列桶失败 ${response.status}：${text.slice(0, 300)}`);
  return JSON.parse(text).map((bucket) => bucket.id ?? bucket.name);
}

async function createBucket(id) {
  const response = await fetch(`${storageBase()}/bucket`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ id, name: id, public: false, file_size_limit: FILE_SIZE_LIMIT }),
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, text: text.slice(0, 300) };
}

const apply = process.argv.includes('--apply');

if (!process.env.PROJECT_REF) throw new Error('缺少 PROJECT_REF');

const existing = await listBuckets();
console.log(`线上已有桶：${existing.length > 0 ? existing.join(', ') : '（无）'}`);

const missing = BUCKETS.filter((bucket) => !existing.includes(bucket.id));
if (missing.length === 0) {
  console.log('三个桶都在，无需创建。');
} else if (!apply) {
  console.log(
    `缺 ${missing.length} 个：${missing.map((bucket) => `${bucket.id}（${bucket.note}）`).join(', ')}`,
  );
  console.log('加 --apply 创建。');
} else {
  let failed = 0;
  for (const bucket of missing) {
    const result = await createBucket(bucket.id);
    if (result.ok) {
      console.log(`创建 ${bucket.id}（${bucket.note}）：ok`);
    } else {
      failed += 1;
      console.log(`创建 ${bucket.id} 失败 ${result.status}：${result.text}`);
    }
  }
  const after = await listBuckets();
  console.log(`创建后线上桶：${after.join(', ')}`);
  if (failed > 0) process.exitCode = 1;
}
