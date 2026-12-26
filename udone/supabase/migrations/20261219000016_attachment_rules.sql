-- 附件规则对齐：15MB / 每实体 10 张 / 白名单补 Excel（客户确认稿 §一 表 7）。
--
-- ## 客户原话（§一 表 7 末行）
--
-- 「水单、发票、付款图片统一规则：支持全格式，单个 15M 以内，最多 10 张；
--   谁的单子谁上传、谁删除。」
--
-- ## 「全格式」怎么落
--
-- 团队评审已裁定**不照做**「全格式」：上传必须有 MIME 白名单，否则任何可执行文件
-- 都能挂到订单上；而且契约层的 `contentType` 是 `z.enum`，真要全格式得把它改成
-- 任意字符串。裁定：**守白名单，补 Word 与 Excel**（这两个是业务上真会用到的：
-- 合同 Word、报价 Excel），并把大小/张数调到 15MB / 10 张。
--
-- ## 为什么必须改数据库函数
--
-- `create_tenant_attachment`（20261216100004 的版本）里硬编码了：
--   - `p_byte_size > 26214400` —— 25MB 硬上限；
--   - `allowed_types` 白名单（图片/PDF/Word，**没有 Excel**）。
--
-- API 层虽按公司策略判（15MB / 10 张），但**数据库是第二道闸**：
-- PostgREST 可直达，绕过 API 的写入也只能被函数里的 CHECK 拦住。
-- 两层口径不一致就会出现「API 放行 12MB，数据库却拒绝」或反之。
--
-- 这里把函数里的 25MB 收紧为 15MB（与契约的 `TENANT_ATTACHMENT_MAX_BYTES`
-- 和公司策略对齐），并把 Excel 两种 MIME 补进 `allowed_types`。
--
-- 注意：数据库这层**不读公司设置**（它在 SECURITY DEFINER 里做策略判断成本高，
-- 而「硬上限」的概念本来就是「不管怎么配都不许超」）。租户策略是 API 层的事，
-- 数据库只兜最粗的那道。
CREATE OR REPLACE FUNCTION public.create_tenant_attachment (
  p_entity_type text,
  p_entity_id uuid,
  p_file_name text,
  p_content_type text,
  p_byte_size bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET
  search_path = '' AS $$
declare
  actor_id uuid := (SELECT auth.uid ());
  current_org_id uuid := public.current_organization_id ();
  new_id uuid := gen_random_uuid();
  normalized_name text := btrim(coalesce(p_file_name, ''));
  normalized_type text := btrim(coalesce(p_content_type, ''));
  safe_name text;
  new_path text;
  required_permission text := case
    when p_entity_type = 'customer' then 'customer.write'
    when p_entity_type = 'settlement' then 'finance.write'
    else 'order.write'
  end;
  allowed_types text[] := array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ];
  -- 单个附件硬上限：客户要 15MB（15728640 字节）。租户策略只能比它更小。
  max_bytes constant bigint := 15728640;
begin
  if current_org_id is null or actor_id is null then
    return jsonb_build_object('status', 'organization_required');
  end if;

  if not (SELECT public.has_permission (required_permission)) then
    return jsonb_build_object('status', 'permission_denied');
  end if;

  if not (SELECT public.tenant_attachment_entity_exists (p_entity_type, p_entity_id)) then
    return jsonb_build_object('status', 'entity_not_found');
  end if;

  if normalized_name = '' or length(normalized_name) > 200 then
    return jsonb_build_object('status', 'invalid_file_name');
  end if;

  if p_byte_size is null or p_byte_size <= 0 or p_byte_size > max_bytes then
    return jsonb_build_object('status', 'attachment_too_large', 'max_bytes', max_bytes);
  end if;

  if not (normalized_type = any (allowed_types)) then
    return jsonb_build_object('status', 'attachment_type_rejected', 'content_type', normalized_type);
  end if;

  safe_name := regexp_replace(normalized_name, '[^A-Za-z0-9._-]', '_', 'g');
  new_path := 'org/' || current_org_id::text || '/' || p_entity_type || '/' ||
    p_entity_id::text || '/' || new_id::text || '-' || safe_name;

  insert into public.tenant_attachments (
    id, organization_id, entity_type, entity_id, file_name, content_type,
    byte_size, storage_path, status, created_by
  )
  values (
    new_id, current_org_id, p_entity_type, p_entity_id, normalized_name,
    normalized_type, p_byte_size, new_path, 'pending', actor_id
  );

  return jsonb_build_object(
    'status', 'created',
    'attachment_id', new_id,
    'storage_path', new_path
  );
end;
$$;