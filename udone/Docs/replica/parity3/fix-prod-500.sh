#!/usr/bin/env bash
# 线上多处 500 修复脚本。填入下面两个占位符后从 udone/ 目录运行。
set -Eeuo pipefail

export SUPABASE_ACCESS_TOKEN="[SUPABASE_ACCESS_TOKEN]"
export PROJECT_REF="[PROJECT_REF]"
API="https://api.supabase.com/v1"

echo "== 1. 迁移对账（只读） =="
node scripts/db/apply-migrations.mjs --dry-run

echo "== 2. 结构体检（只读） =="
node scripts/db/verify-schema.mjs

echo "== 3. 应用缺失迁移（按需） =="
node scripts/db/apply-migrations.mjs --apply

echo "== 4. 刷新 PostgREST schema cache =="
curl -fsS -X POST "$API/projects/$PROJECT_REF/database/query" \
  -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"NOTIFY pgrst, '"'"'reload schema'"'"';"}'
echo

echo "== 5. 复核结构 =="
node scripts/db/verify-schema.mjs

echo "== 6. 补账号后手工验证 =="
echo "在 Supabase Auth 创建 admin_55 对应账号，并加入 public.organization_members (status=active)。"
echo "然后浏览器登录 https://udone-oms-production.qq151536422.workers.dev/ 逐页检查。"
