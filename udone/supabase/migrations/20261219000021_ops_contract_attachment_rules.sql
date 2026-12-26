-- 合同附件（ops schema）也收到 15MB，白名单补 .doc/.xls。
--
-- 上一轮把「租户附件」的 25MB/10 张收到 15MB 并补了 Excel
-- （20261219000016）。`ops.create_contract_attachment` 是**另一套**——
-- ops schema 的合同域，自己的白名单与 25MB 上限，当时没动。
--
-- 现在对齐：同样是附件，两套口径不一致，运维与产品都说不清「到底几 MB」。
--
-- 白名单补 `application/msword`（.doc）与 `application/vnd.ms-excel`（.xls）：
-- 租户附件那边已经补了这两种，合同这边同样是 Word/Excel，不该只有新格式。
CREATE OR REPLACE FUNCTION ops.create_contract_attachment (
  p_contract_id uuid,
  p_file_name text,
  p_content_type text,
  p_byte_size bigint
) returns jsonb language plpgsql security definer
SET
  search_path = '' AS $$
declare
  actor_id uuid := ops.current_operator_id();
  new_id uuid := gen_random_uuid();
  normalized_name text := btrim(coalesce(p_file_name, ''));
  normalized_type text := btrim(coalesce(p_content_type, ''));
  storage text;
  allowed_types text[] := array[
    'application/pdf',
    'image/png',
    'image/jpeg',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ];
begin
  perform ops.require_permission('contract.write');

  if not exists (
    select 1 from ops.contracts as contract where contract.id = p_contract_id
  ) then
    return jsonb_build_object('status', 'contract_not_found');
  end if;

  -- 文件名缺失没有专属词（词表里没有 attachment_name_required），归到
  -- `items_required` 这个通用 400 上，details.field 说明是哪个字段。
  if normalized_name = '' then
    return jsonb_build_object('status', 'items_required', 'field', 'fileName');
  end if;

  if p_byte_size is null or p_byte_size <= 0 or p_byte_size > 15728640 then
    return jsonb_build_object(
      'status', 'attachment_too_large',
      'max_bytes', 15728640
    );
  end if;

  if not (normalized_type = any (allowed_types)) then
    return jsonb_build_object(
      'status', 'attachment_type_rejected',
      'content_type', normalized_type
    );
  end if;

  storage := 'contracts/'
    || p_contract_id::text
    || '/'
    || new_id::text
    || '/'
    || normalized_name;

  insert into ops.contract_attachments (
    id, contract_id, file_name, content_type, byte_size, storage_path, status,
    uploaded_by
  )
  values (
    new_id,
    p_contract_id,
    normalized_name,
    normalized_type,
    p_byte_size,
    storage,
    'pending',
    actor_id
  );

  perform ops.write_audit(
    'contract.attachment_added',
    'contract_attachment',
    new_id,
    null,
    null,
    jsonb_build_object(
      'contractId', p_contract_id,
      'fileName', normalized_name,
      'contentType', normalized_type,
      'byteSize', p_byte_size,
      'status', 'pending'
    ),
    null
  );

  return jsonb_build_object('status', 'ok', 'attachment', ops.attachment_json(new_id));
end;
$$;