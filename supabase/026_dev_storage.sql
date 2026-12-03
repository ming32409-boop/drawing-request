-- =====================================================================
-- 026：開發確認的檔案存放（Supabase Storage 私有空間 dev-files）
--
-- 檔案位置一律是 dev/<開發案 id>/<檔名>：
--   drawing-r<版次>-<亂碼>.pdf|png|jpg   圖面（每一版一個）
--   sig-<角色>-r<版次>-<亂碼>.png        手寫簽名（design、sales、supervisor、chair、salescancel、devcancel）
--   signed-r<版次>-<亂碼>.pdf            已簽認（或結案）PDF
--
-- 權限：
--   - 上傳：開發部（建案前就能上傳到新 id 的資料夾）；案件進行中的業務、主管、董事長（簽名）。
--   - 讀取：看得到這個開發案的人；「開發取消」的簽名與 PDF 只有開發部讀得到。
--   - 不開放修改、刪除（同一個檔名不能覆蓋；舊檔留存）。結案封存後由後端刪除。
--
-- 空間：bucket 單檔上限 20MB，只收 PDF、PNG、JPEG。結案後由每天的自動備份把已簽認 PDF
--       封存到 Google 雲端硬碟，再刪掉 Supabase 上的檔案（第 4 步）。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（025 之後）。
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dev-files', 'dev-files', false, 20971520, array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 從檔案位置取出開發案 id（格式不對就回傳 null）
create function public._dev_path_case(p_name text) returns uuid
language sql immutable set search_path = ''
as $$
  select case when p_name ~ '^dev/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,120}$'
              then split_part(p_name, '/', 2)::uuid end
$$;

-- 能不能上傳這個位置
create function public.me_can_upload_dev(p_name text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_case uuid := public._dev_path_case(p_name);
  c public.dev_cases;
begin
  if v_case is null or not public.me_is_active() then return false; end if;
  select * into c from public.dev_cases where id = v_case;
  if not found then
    return public.me_is_dev();                       -- 建案前先上傳圖面與設計簽名
  end if;
  if c.status not in ('待業務確認', '待主管簽核', '待董事長批示', '退回修改')
     and not (c.status in ('已簽認', '主管否決', '業務取消', '開發取消') and split_part(p_name, '/', 3) like 'signed-%') then
    return false;                                     -- 結案後只能補上已簽認 PDF
  end if;
  return public.me_is_dev()
      or c.sales_id = auth.uid()
      or c.supervisor_id = auth.uid()
      or (c.status = '待董事長批示' and public.me_is_chairman())
      or (split_part(p_name, '/', 3) like 'signed-%' and public.me_can_view_dev(v_case));
end;
$$;

-- 能不能讀取這個檔案
create function public.me_can_read_dev_file(p_name text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_case uuid := public._dev_path_case(p_name);
  v_status text;
begin
  if v_case is null or not public.me_can_view_dev(v_case) then return false; end if;
  if public.me_is_dev() then return true; end if;
  select status into v_status from public.dev_cases where id = v_case;
  -- 開發取消：業務那邊只看到「已結案」，取消簽名與結案 PDF 不給讀
  if split_part(p_name, '/', 3) like 'sig-devcancel-%' then return false; end if;
  if v_status = '開發取消' and split_part(p_name, '/', 3) like 'signed-%' then return false; end if;
  return true;
end;
$$;

create policy dev_files_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'dev-files' and public.me_can_upload_dev(name));
create policy dev_files_select on storage.objects
  for select to authenticated
  using (bucket_id = 'dev-files' and public.me_can_read_dev_file(name));
-- 沒有 update、delete 政策：前端不能覆蓋或刪除檔案


-- ---------------------------------------------------------------------
-- 結案後登記已簽認 PDF（結案的那支手機產生並上傳；失敗時任何看得到的人可補上，每一版只登記一次）
-- ---------------------------------------------------------------------
alter table public.dev_files add column created_by uuid references public.profiles (id);
alter table public.dev_files add constraint dev_files_one_per_rev unique (case_id, rev, kind);

create function public.dev_register_pdf(p_case uuid, p_path text, p_sha256 text, p_size integer)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare c public.dev_cases;
begin
  if not public.me_can_view_dev(p_case) then
    raise exception '找不到這個開發案，或你沒有權限查看' using errcode = '42501';
  end if;
  select * into c from public.dev_cases where id = p_case;
  if c.status not in ('已簽認', '主管否決', '業務取消', '開發取消') then
    raise exception '開發案還沒結案，不能登記 PDF' using errcode = '22023';
  end if;
  if c.status = '開發取消' and not public.me_is_dev() then
    raise exception '找不到這個開發案，或你沒有權限查看' using errcode = '42501';
  end if;
  if p_path is null or p_path !~ ('^dev/' || p_case::text || '/signed-r[0-9]+-[A-Za-z0-9]{6,40}\.pdf$') then
    raise exception 'PDF 檔案位置不正確' using errcode = '22023';
  end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_size is null or p_size not between 1 and 20971520 then
    raise exception 'PDF 檔案資訊不正確' using errcode = '22023';
  end if;
  insert into public.dev_files (case_id, rev, kind, file_path, sha256, file_size, created_by)
  values (p_case, c.rev, 'signed_pdf', p_path, p_sha256, p_size, auth.uid())
  on conflict (case_id, rev, kind) do nothing;
  return found;
end;
$$;

revoke all on function public._dev_path_case(text), public.me_can_upload_dev(text), public.me_can_read_dev_file(text),
  public.dev_register_pdf(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.me_can_upload_dev(text), public.me_can_read_dev_file(text),
  public.dev_register_pdf(uuid, text, text, integer) to authenticated;
grant execute on function public._dev_path_case(text) to authenticated;
grant execute on all functions in schema public to service_role;
