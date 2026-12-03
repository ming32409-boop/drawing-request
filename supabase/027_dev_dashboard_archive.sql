-- =====================================================================
-- 027：開發確認第 4 步——看板、備份、封存、刪除帳號提示
--
-- 1. 看板 dev_dashboard 多回傳：各業務件數、處理速度、退回／取消原因、封存件數
-- 2. 每天的自動備份（backup_export）加入開發確認的資料表
-- 3. 結案 PDF 封存到 Google 雲端硬碟：
--      dev_archive_list  列出「結案超過 N 天、已有結案 PDF、還沒封存」的開發案
--      dev_archive_done  雲端硬碟存好、SHA-256 核對相同後，記下雲端硬碟檔案 ID，
--                        並回傳這個案子在 Supabase 上的所有檔案位置（由後端刪除省空間）
--    兩個函式都要「備份碼」，而且只有後端（Edge Function dev-archive）能呼叫。
--    封存後在系統裡還看得到資料與簽核紀錄；圖面與 PDF 改向開發部索取（雲端硬碟）。
-- 4. 刪除帳號：有開發確認紀錄的帳號顯示清楚的中文原因（請改用停用）
--
-- 執行方式：在 Supabase SQL Editor 執行一次（026 之後）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 看板
-- ---------------------------------------------------------------------
create or replace function public.dev_dashboard(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_from timestamptz := coalesce(p_from, date '2000-01-01')::timestamp at time zone 'Asia/Taipei';
  v_to   timestamptz := (coalesce(p_to, date '2999-12-31') + 1)::timestamp at time zone 'Asia/Taipei';
begin
  if not (public.me_is_dcc() or public.me_is_dev_manager()) then
    raise exception '只有文管與開發部主管可以看開發確認看板' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
        'total', count(*),
        'open', count(*) filter (where status in ('待業務確認', '待主管簽核', '待董事長批示', '退回修改')),
        'returned', count(*) filter (where status = '退回修改'),
        'signed', count(*) filter (where status = '已簽認'),
        'vetoed', count(*) filter (where status = '主管否決'),
        'sales_cancel', count(*) filter (where status = '業務取消'),
        'dev_cancel', count(*) filter (where status = '開發取消'),
        'revised', count(*) filter (where rev > 1),
        'archived', count(*) filter (where archived_at is not null))
      from public.dev_cases where created_at >= v_from and created_at < v_to),
    -- 建案到已簽認的時間（小時）
    'speed', (select jsonb_build_object('n', count(*),
        'avg_hours', round((avg(extract(epoch from closed_at - created_at)) / 3600)::numeric, 1),
        'median_hours', round((percentile_cont(0.5) within group (order by extract(epoch from closed_at - created_at)) / 3600)::numeric, 1))
      from public.dev_cases where status = '已簽認' and created_at >= v_from and created_at < v_to),
    'waiting', coalesce((select jsonb_agg(w order by w->>'since') from (
        select jsonb_build_object('id', c.id, 'case_no', c.case_no, 'sample_name', c.sample_name, 'status', c.status,
               'sales_name', sp.display_name,
               'waiting_for', case c.status when '待業務確認' then sp.display_name when '待主管簽核' then su.display_name
                              when '待董事長批示' then '董事長' else '開發部' end,
               'since', (select max(e.created_at) from public.dev_events e where e.case_id = c.id and e.action not in ('同意機密聲明', '提醒'))) w
        from public.dev_cases c join public.profiles sp on sp.id = c.sales_id left join public.profiles su on su.id = c.supervisor_id
        where c.status in ('待業務確認', '待主管簽核', '待董事長批示', '退回修改')) t), '[]'::jsonb),
    'by_sales', coalesce((select jsonb_agg(x order by (x->>'total')::int desc, x->>'name') from (
        select jsonb_build_object('name', p.display_name, 'total', count(*),
               'signed', count(*) filter (where c.status = '已簽認'),
               'open', count(*) filter (where c.status in ('待業務確認', '待主管簽核', '待董事長批示', '退回修改')),
               'cancelled', count(*) filter (where c.status in ('業務取消', '開發取消', '主管否決'))) x
        from public.dev_cases c join public.profiles p on p.id = c.sales_id
        where c.created_at >= v_from and c.created_at < v_to
        group by p.display_name) t), '[]'::jsonb),
    'reasons', coalesce((select jsonb_agg(x order by (x->>'n')::int desc) from (
        select jsonb_build_object('action', e.action, 'note', left(e.note, 60), 'n', count(*)) x
        from public.dev_events e join public.dev_cases c on c.id = e.case_id
        where e.action in ('退回修改', '主管否決', '業務取消', '開發取消')
          and c.created_at >= v_from and c.created_at < v_to
        group by e.action, left(e.note, 60)
        order by count(*) desc limit 12) t), '[]'::jsonb)
  );
end;
$$;


-- ---------------------------------------------------------------------
-- 2. 自動備份加入開發確認（其他內容與 019 相同）
-- ---------------------------------------------------------------------
create or replace function public.backup_export(p_token text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_s public.backup_settings;
  v_today date := (now() at time zone 'Asia/Taipei')::date;
begin
  select * into v_s from public.backup_settings where id;
  if v_s.token_hash is null or p_token is null
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> v_s.token_hash then
    raise exception '備份碼錯誤或已失效，請到「管理設定 → 系統」重新產生' using errcode = '28000';
  end if;
  if v_s.day = v_today and v_s.day_count >= 24 then
    raise exception '今天已經備份太多次，明天再試' using errcode = 'P0001';
  end if;
  update public.backup_settings
     set last_backup_at = now(),
         day_count = case when day = v_today then day_count + 1 else 1 end,
         day = v_today
   where id;

  return jsonb_build_object(
    'generated_at', now(),
    'format', 4,
    'export', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from public._export_rows() x), '[]'::jsonb),
    'tables', jsonb_build_object(
      'departments',    coalesce((select jsonb_agg(to_jsonb(d) order by d.sort_order, d.id) from public.departments d), '[]'::jsonb),
      'profiles',       coalesce((select jsonb_agg(jsonb_build_object(
                          'id', p.id, 'line_user_id', p.line_user_id, 'display_name', p.display_name,
                          'is_admin', p.is_admin, 'is_issuer', p.is_issuer, 'is_dcc', p.is_dcc, 'active', p.active,
                          'is_dev', p.is_dev, 'is_dev_approver', p.is_dev_approver, 'is_chairman', p.is_chairman,
                          'away_until', p.away_until, 'created_at', p.created_at) order by p.created_at) from public.profiles p), '[]'::jsonb),
      'requests',       coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at) from public.requests r), '[]'::jsonb),
      'request_items',  coalesce((select jsonb_agg(to_jsonb(i) order by i.request_id, i.seq) from public.request_items i), '[]'::jsonb),
      'request_test_reports', coalesce((select jsonb_agg(to_jsonb(t) order by t.request_id, t.report_id) from public.request_test_reports t), '[]'::jsonb),
      'request_events', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.request_events e), '[]'::jsonb),
      'products',       coalesce((select jsonb_agg(to_jsonb(x) order by x.code) from public.products x), '[]'::jsonb),
      'test_reports',   coalesce((select jsonb_agg(to_jsonb(t) order by t.sort_order, t.id) from public.test_reports t), '[]'::jsonb),
      -- 開發確認
      'dev_cases',      coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at) from public.dev_cases c), '[]'::jsonb),
      'dev_revisions',  coalesce((select jsonb_agg(to_jsonb(r) order by r.case_id, r.rev) from public.dev_revisions r), '[]'::jsonb),
      'dev_signatures', coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from public.dev_signatures s), '[]'::jsonb),
      'dev_events',     coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.dev_events e), '[]'::jsonb),
      'dev_acks',       coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at) from public.dev_acks a), '[]'::jsonb),
      'dev_files',      coalesce((select jsonb_agg(to_jsonb(f) order by f.id) from public.dev_files f), '[]'::jsonb)
    ));
end;
$$;


-- ---------------------------------------------------------------------
-- 3. 封存到 Google 雲端硬碟
-- ---------------------------------------------------------------------
alter table public.dev_cases add column archived_at timestamptz;
alter table public.dev_files drop constraint dev_files_kind_check;
alter table public.dev_files add constraint dev_files_kind_check check (kind in ('signed_pdf', 'drawing'));

create function public._dev_backup_token_ok(p_token text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.backup_settings s
                 where s.id and s.token_hash is not null and p_token is not null
                   and encode(sha256(convert_to(p_token, 'UTF8')), 'hex') = s.token_hash)
$$;

-- 要封存的開發案：結案超過 p_days 天、已有結案 PDF、還沒封存（一次最多 20 件）
create function public.dev_archive_list(p_token text, p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public._dev_backup_token_ok(p_token) then
    raise exception '備份碼錯誤或已失效，請到「管理設定 → 系統」重新產生' using errcode = '28000';
  end if;
  return coalesce((select jsonb_agg(x order by x->>'closed_at') from (
    select jsonb_build_object(
      'case_id', c.id, 'case_no', c.case_no, 'sample_name', c.sample_name, 'status', c.status, 'rev', c.rev,
      'closed_at', c.closed_at,
      'pdf_path', f.file_path, 'pdf_sha256', f.sha256,
      'drawing_path', r.file_path, 'drawing_name', r.file_name, 'drawing_sha256', r.sha256) x
    from public.dev_cases c
    join public.dev_files f on f.case_id = c.id and f.kind = 'signed_pdf' and f.rev = c.rev and f.file_path is not null
    join public.dev_revisions r on r.case_id = c.id and r.rev = c.rev
    where c.archived_at is null and c.closed_at is not null
      and c.status in ('已簽認', '主管否決', '業務取消', '開發取消')
      and c.closed_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 7))
    order by c.closed_at
    limit 20) t), '[]'::jsonb);
end;
$$;

-- 雲端硬碟存好後回報：核對 SHA-256、記下檔案 ID，回傳要刪除的 Supabase 檔案位置
create function public.dev_archive_done(p_token text, p_case uuid, p_pdf_sha256 text, p_pdf_drive_id text,
                                        p_drawing_sha256 text, p_drawing_drive_id text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c public.dev_cases;
  f public.dev_files;
  r public.dev_revisions;
begin
  if not public._dev_backup_token_ok(p_token) then
    raise exception '備份碼錯誤或已失效，請到「管理設定 → 系統」重新產生' using errcode = '28000';
  end if;
  select * into c from public.dev_cases where id = p_case for update;
  if not found or c.archived_at is not null or c.closed_at is null
     or c.closed_at >= now() - interval '7 days' then
    raise exception '這個開發案不需要封存' using errcode = '22023';
  end if;
  select * into f from public.dev_files where case_id = c.id and kind = 'signed_pdf' and rev = c.rev;
  select * into r from public.dev_revisions where case_id = c.id and rev = c.rev;
  if f.id is null or f.file_path is null then
    raise exception '這個開發案還沒有結案 PDF' using errcode = '22023';
  end if;
  if lower(coalesce(p_pdf_sha256, '')) <> f.sha256 or lower(coalesce(p_drawing_sha256, '')) <> r.sha256 then
    raise exception '雲端硬碟上的檔案和系統紀錄不符（SHA-256 不同），沒有封存' using errcode = '22023';
  end if;
  if char_length(coalesce(btrim(p_pdf_drive_id), '')) not between 10 and 200
     or char_length(coalesce(btrim(p_drawing_drive_id), '')) not between 10 and 200 then
    raise exception '缺少雲端硬碟檔案 ID' using errcode = '22023';
  end if;
  update public.dev_files set drive_file_id = btrim(p_pdf_drive_id), archived_at = now(), file_path = null where id = f.id;
  insert into public.dev_files (case_id, rev, kind, file_path, sha256, file_size, drive_file_id, archived_at)
  values (c.id, c.rev, 'drawing', null, r.sha256, r.file_size, btrim(p_drawing_drive_id), now());
  update public.dev_cases set archived_at = now() where id = c.id;
  -- 這個案子在 Supabase 上的所有檔案（各版圖面、簽名、PDF）
  return jsonb_build_object('case_no', c.case_no, 'paths',
    (select coalesce(jsonb_agg(p), '[]'::jsonb) from (
       select file_path p from public.dev_revisions where case_id = c.id
       union select image_path from public.dev_signatures where case_id = c.id
       union select f.file_path) t where p is not null));
end;
$$;


-- ---------------------------------------------------------------------
-- 4. 刪除帳號：有開發確認紀錄的帳號不能刪（其他檢查與 014 相同）
-- ---------------------------------------------------------------------
create or replace function public.admin_delete_user(p_user_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_name text;
  v_depts text;
  v_history bigint;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以刪除帳號' using errcode = '42501';
  end if;
  select display_name into v_name from public.profiles where id = p_user_id;
  if v_name is null then
    raise exception '找不到這個帳號（可能已經刪除）' using errcode = 'P0002';
  end if;
  if p_user_id = auth.uid() then
    raise exception '不能刪除自己的帳號' using errcode = 'P0001';
  end if;

  select string_agg(name, '、' order by sort_order, id) into v_depts
  from public.departments where manager_id = p_user_id;
  if v_depts is not null then
    raise exception '% 是 % 的部門主管，請先在「部門與主管」換人再刪除', v_name, v_depts using errcode = 'P0001';
  end if;

  select (select count(*) from public.requests
           where p_user_id in (applicant_id, stage1_by, stage2_by, delivered_by)
              or claimed_by = p_user_id)
       + (select count(*) from public.request_events where actor_id = p_user_id)
    into v_history;
  if v_history > 0 then
    raise exception '% 已有申請或簽核紀錄，不能刪除（紀錄要對得到人）。要讓他不能再使用，請關閉「啟用帳號」', v_name using errcode = 'P0001';
  end if;
  select (select count(*) from public.dev_cases where p_user_id in (created_by, sales_id) or supervisor_id = p_user_id)
       + (select count(*) from public.dev_events where actor_id = p_user_id)
       + (select count(*) from public.dev_signatures where p_user_id in (signer_id, operator_id))
    into v_history;
  if v_history > 0 then
    raise exception '% 已有開發確認紀錄，不能刪除（紀錄要對得到人）。要讓他不能再使用，請關閉「啟用帳號」', v_name using errcode = 'P0001';
  end if;

  delete from public.notifications where recipient_id = p_user_id;
  delete from public.dev_notifications where recipient_id = p_user_id;
  delete from auth.users where id = p_user_id;   -- profiles 會一起刪除
  return v_name;
end;
$$;


-- ---------------------------------------------------------------------
-- 權限
-- ---------------------------------------------------------------------
revoke all on function public._dev_backup_token_ok(text), public.dev_archive_list(text, integer),
  public.dev_archive_done(text, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.dev_archive_list(text, integer),
  public.dev_archive_done(text, uuid, text, text, text, text) to service_role;
revoke all on function public.dev_dashboard(date, date), public.backup_export(text), public.admin_delete_user(uuid) from public, anon;
grant execute on function public.dev_dashboard(date, date), public.admin_delete_user(uuid) to authenticated;
grant execute on function public.backup_export(text) to anon, authenticated;
grant execute on all functions in schema public to service_role;
