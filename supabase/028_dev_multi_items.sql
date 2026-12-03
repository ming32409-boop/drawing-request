-- =====================================================================
-- 028：開發確認——一張紀錄表多個品項、設計格不用簽名
--
-- 1. 一個開發案（一張紀錄表）可以有 1～10 個品項，每個品項一張圖面。
--    dev_revisions 改成「每一版 × 每個品項」一筆：多了 item_no、sample_name、stamp_box。
--    dev_cases.sample_name 改存品項名稱摘要（「A、B、C」），清單、搜尋、通知照舊使用。
--    業務與主管只簽一次，簽名蓋到每一張圖的章格上。
-- 2. 開發部建案、改版不用手寫簽名（圖面上的「設計」章格留白）。
--    舊案子已經有的設計簽名保留，不影響。
-- 3. 品項名稱由開發部決定（系統會從圖面的圖名自動帶入），業務的資料欄不再修改樣品名稱。
-- 4. 改版時可以只換其中幾張圖，其他品項沿用上一版的圖面。
-- 5. 封存：dev_archive_list 多回傳 drawings（每個品項的圖面），dev_archive_done 收 p_drawings。
--    沿用舊的單張參數也可以（只限一個品項的案子），自動備份程式更新前不會出錯。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（027 之後）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 資料表
-- ---------------------------------------------------------------------
alter table public.dev_revisions add column item_no smallint not null default 1
  constraint dev_revisions_item_check check (item_no between 1 and 10);
alter table public.dev_revisions add column sample_name text;
alter table public.dev_revisions add column stamp_box jsonb;

-- 舊資料補上品項名稱與章格位置（只在這次搬移時暫停「只能新增」保護）
alter table public.dev_revisions disable trigger dev_revisions_append_only;
update public.dev_revisions r set sample_name = c.sample_name, stamp_box = c.stamp_box
from public.dev_cases c where c.id = r.case_id;
alter table public.dev_revisions enable trigger dev_revisions_append_only;

alter table public.dev_revisions alter column sample_name set not null;
alter table public.dev_revisions alter column stamp_box set not null;
alter table public.dev_revisions add constraint dev_revisions_sample_name_check
  check (char_length(btrim(sample_name)) between 1 and 100);
alter table public.dev_revisions add constraint dev_revisions_stamp_box_check check (
  jsonb_typeof(stamp_box->'x') = 'number' and jsonb_typeof(stamp_box->'y') = 'number'
  and jsonb_typeof(stamp_box->'w') = 'number' and jsonb_typeof(stamp_box->'h') = 'number'
  and (stamp_box->>'x')::numeric between 0 and 1 and (stamp_box->>'y')::numeric between 0 and 1
  and (stamp_box->>'w')::numeric between 0.02 and 1 and (stamp_box->>'h')::numeric between 0.02 and 1);
alter table public.dev_revisions drop constraint dev_revisions_case_id_rev_key;
alter table public.dev_revisions add constraint dev_revisions_case_rev_item_key unique (case_id, rev, item_no);

-- 摘要可能比單一名稱長
alter table public.dev_cases drop constraint dev_cases_sample_name_check;
alter table public.dev_cases add constraint dev_cases_sample_name_check
  check (char_length(btrim(sample_name)) between 1 and 200);

-- 封存的圖面每個品項一筆（已簽認 PDF 的 item_no 是 0）
alter table public.dev_files add column item_no smallint not null default 0;
alter table public.dev_files drop constraint dev_files_one_per_rev;
alter table public.dev_files add constraint dev_files_one_per_rev unique (case_id, rev, kind, item_no);


-- ---------------------------------------------------------------------
-- 2. 內部函式
-- ---------------------------------------------------------------------
-- 品項名稱摘要：「A、B、C」，太長截斷
create function public._dev_items_summary(p_case uuid, p_rev smallint) returns text
language sql stable security definer set search_path = ''
as $$
  select case when char_length(s) > 200 then left(s, 199) || '…' else s end
  from (select string_agg(btrim(sample_name), '、' order by item_no) s
        from public.dev_revisions where case_id = p_case and rev = p_rev) t
$$;

-- 檢查一個品項的圖面資料
create function public._dev_check_item(p_case uuid, p_item jsonb, p_no integer) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if char_length(btrim(coalesce(p_item->>'sample_name', ''))) not between 1 and 100 then
    raise exception '請填寫品項 % 的樣品名稱（100 字以內）', p_no using errcode = '22023';
  end if;
  if coalesce(p_item->>'file_path', '') !~ ('^dev/' || p_case::text || '/[A-Za-z0-9._-]{1,120}$') then
    raise exception '請先上傳品項 % 的圖面', p_no using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_item->>'file_name', ''))) not between 1 and 200
     or coalesce(p_item->>'sha256', '') !~ '^[0-9a-fA-F]{64}$'
     or coalesce(p_item->>'file_size', '') !~ '^[0-9]{1,9}$'
     or (p_item->>'file_size')::integer not between 1 and 20971520 then
    raise exception '品項 % 的圖面資訊不正確，請重新選擇圖面', p_no using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. 建案：多個品項、不用設計簽名
-- ---------------------------------------------------------------------
drop function public.dev_create_case(uuid, uuid, text, text, text, text, date, text, jsonb, text, text, text, integer, text, text, text);

-- p_items：[{sample_name, file_path, file_name, sha256, file_size, stamp_box}, …]，1～10 個
create function public.dev_create_case(
  p_id uuid, p_sales_id uuid, p_func text,
  p_drawing_no text, p_init_drawing text, p_quote_done date, p_dev_note text, p_items jsonb
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_day   date := (now() at time zone 'Asia/Taipei')::date;
  v_seq   integer;
  v_no    text;
  v_n     integer;
  v_box   jsonb;
  v_first jsonb;
  it      jsonb;
  i       integer := 0;
begin
  if not public.me_is_dev() then
    raise exception '只有開發部可以建立開發案' using errcode = '42501';
  end if;
  if p_id is null or exists (select 1 from public.dev_cases where id = p_id) then
    raise exception '開發案編號無效，請重新整理後再試' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_sales_id and active) then
    raise exception '請選擇已啟用的業務' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '請至少加入一個品項（樣品名稱＋圖面）' using errcode = '22023';
  end if;
  v_n := jsonb_array_length(p_items);
  if v_n > 10 then
    raise exception '一張紀錄表最多 10 個品項' using errcode = '22023';
  end if;
  for it in select value from jsonb_array_elements(p_items) loop
    i := i + 1;
    perform public._dev_check_item(p_id, it, i);
  end loop;
  if (select count(distinct value->>'file_path') from jsonb_array_elements(p_items)) <> v_n then
    raise exception '每個品項要上傳自己的圖面' using errcode = '22023';
  end if;
  v_first := p_items->0;

  insert into public.dev_counters (day, last) values (v_day, 1)
  on conflict (day) do update set last = public.dev_counters.last + 1
  returning last into v_seq;
  v_no := 'DEV-' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, 3, '0');

  insert into public.dev_cases (id, case_no, created_by, sales_id, sample_name, func,
                                drawing_no, init_drawing, quote_done, dev_note, stamp_box)
  values (p_id, v_no, auth.uid(), p_sales_id, btrim(v_first->>'sample_name'), btrim(coalesce(p_func, '')),
          btrim(coalesce(p_drawing_no, '')), btrim(coalesce(p_init_drawing, '')), p_quote_done,
          btrim(coalesce(p_dev_note, '')),
          coalesce(v_first->'stamp_box', '{"x":0.08,"y":0.64,"w":0.19,"h":0.18,"grid":false}'::jsonb));
  i := 0;
  for it in select value from jsonb_array_elements(p_items) loop
    i := i + 1;
    v_box := coalesce(it->'stamp_box', '{"x":0.08,"y":0.64,"w":0.19,"h":0.18,"grid":false}'::jsonb);
    insert into public.dev_revisions (case_id, rev, item_no, sample_name, file_path, file_name, sha256, file_size,
                                      stamp_box, note, created_by)
    values (p_id, 1, i, btrim(it->>'sample_name'), it->>'file_path', btrim(it->>'file_name'), lower(it->>'sha256'),
            (it->>'file_size')::integer, v_box, '初版', auth.uid());
  end loop;
  update public.dev_cases set sample_name = public._dev_items_summary(p_id, 1::smallint) where id = p_id;
  perform public._dev_event(p_id, '建案', case when v_n > 1 then v_n || ' 個品項，' else '' end || '送業務確認');
  perform public._dev_notify(p_id, p_sales_id, '待業務確認');
  return v_no;
end;
$$;


-- ---------------------------------------------------------------------
-- 4. 改版：可以只換其中幾張圖、改品項名稱；不用設計簽名
-- ---------------------------------------------------------------------
drop function public.dev_revise(uuid, text, text, jsonb, text, text, text, integer, text, text, text);

-- p_items：每個現有品項一筆，依品項順序。
--   換圖：{sample_name, file_path, file_name, sha256, file_size, stamp_box}
--   沿用：{sample_name}（可以只改名稱；stamp_box 可省略）
create function public.dev_revise(p_case uuid, p_note text, p_drawing_no text, p_items jsonb)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r       public.dev_cases;
  v_note  text;
  v_n     integer;
  v_new   integer := 0;
  it      jsonb;
  old     public.dev_revisions;
  i       integer := 0;
begin
  r := public._dev_lock(p_case, array['退回修改']);
  if not public.me_is_dev() then
    raise exception '只有開發部可以改版' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception '請填寫修改說明' using errcode = '22023';
  end if;
  v_note := left(btrim(p_note), 500);
  select count(*) into v_n from public.dev_revisions where case_id = p_case and rev = r.rev;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) <> v_n then
    raise exception '品項數量不符，請重新整理後再試' using errcode = '22023';
  end if;
  for it in select value from jsonb_array_elements(p_items) loop
    i := i + 1;
    if it ? 'file_path' then
      perform public._dev_check_item(p_case, it, i);
      if exists (select 1 from public.dev_revisions where case_id = p_case and file_path = it->>'file_path') then
        raise exception '品項 % 的圖面和舊版相同，請上傳修改後的圖面', i using errcode = '22023';
      end if;
      v_new := v_new + 1;
    elsif char_length(btrim(coalesce(it->>'sample_name', ''))) not between 1 and 100 then
      raise exception '請填寫品項 % 的樣品名稱（100 字以內）', i using errcode = '22023';
    end if;
  end loop;
  if v_new = 0 then
    raise exception '請至少換一張修改後的圖面' using errcode = '22023';
  end if;

  update public.dev_cases set rev = rev + 1, status = '待業務確認', supervisor_id = null, face_to_face = false,
    decision = null, need_chair = false,
    drawing_no = btrim(coalesce(p_drawing_no, drawing_no)), updated_at = now()
  where id = p_case;
  i := 0;
  for it in select value from jsonb_array_elements(p_items) loop
    i := i + 1;
    select * into old from public.dev_revisions where case_id = p_case and rev = r.rev and item_no = i;
    if it ? 'file_path' then
      insert into public.dev_revisions (case_id, rev, item_no, sample_name, file_path, file_name, sha256, file_size,
                                        stamp_box, note, created_by)
      values (p_case, r.rev + 1, i, btrim(it->>'sample_name'), it->>'file_path', btrim(it->>'file_name'),
              lower(it->>'sha256'), (it->>'file_size')::integer, coalesce(it->'stamp_box', old.stamp_box),
              v_note, auth.uid());
    else
      insert into public.dev_revisions (case_id, rev, item_no, sample_name, file_path, file_name, sha256, file_size,
                                        stamp_box, note, created_by)
      values (p_case, r.rev + 1, i, btrim(it->>'sample_name'), old.file_path, old.file_name, old.sha256, old.file_size,
              coalesce(it->'stamp_box', old.stamp_box), v_note, auth.uid());
    end if;
  end loop;
  update public.dev_cases set sample_name = public._dev_items_summary(p_case, (r.rev + 1)::smallint),
    stamp_box = (select stamp_box from public.dev_revisions where case_id = p_case and rev = r.rev + 1 and item_no = 1)
  where id = p_case;
  perform public._dev_event(p_case, '改版', v_note || '；舊版簽名作廢，送業務重新確認');
  perform public._dev_notify(p_case, r.sales_id, '待業務確認');
  return '待業務確認';
end;
$$;


-- ---------------------------------------------------------------------
-- 5. 業務簽名：不再修改樣品名稱（品項名稱由開發部決定，不對請按「需要修改」）
-- ---------------------------------------------------------------------
create or replace function public.dev_sales_sign(
  p_case uuid, p_rev smallint, p_form jsonb, p_supervisor_id uuid, p_face boolean,
  p_sig_path text, p_sig_sha256 text, p_statement text, p_user_agent text default ''
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  f jsonb := coalesce(p_form, '{}'::jsonb);
begin
  r := public._dev_lock(p_case, array['待業務確認']);
  if r.sales_id <> auth.uid() then
    raise exception '只有這個開發案的業務可以簽名' using errcode = '42501';
  end if;
  if p_rev is distinct from r.rev then
    raise exception '圖面已經改版，請重新整理後再確認' using errcode = '22023';
  end if;
  if not exists (select 1 from public.dev_acks where case_id = p_case and user_id = auth.uid()) then
    raise exception '請先同意機密圖面管制通知' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(f->>'customer', ''))) = 0 then
    raise exception '請填寫客戶名稱' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(f->>'func', ''))) = 0 then
    raise exception '請填寫產品功能描述' using errcode = '22023';
  end if;
  if nullif(f->>'use_date', '') is null then
    raise exception '請選擇預計使用（出貨）時間' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_supervisor_id and active and is_dev_approver) then
    raise exception '請選擇主管' using errcode = '22023';
  end if;

  update public.dev_cases set
    customer = btrim(f->>'customer'), contact = btrim(coalesce(f->>'contact', '')),
    phone = btrim(coalesce(f->>'phone', '')), mobile = btrim(coalesce(f->>'mobile', '')), fax = btrim(coalesce(f->>'fax', '')),
    project = btrim(coalesce(f->>'project', '')), site = btrim(coalesce(f->>'site', '')), qty = btrim(coalesce(f->>'qty', '')),
    is_sample = coalesce((f->>'is_sample')::boolean, true),
    func = btrim(f->>'func'),
    quote_date = nullif(f->>'quote_date', '')::date, use_date = (f->>'use_date')::date,
    supervisor_id = p_supervisor_id, face_to_face = coalesce(p_face, false),
    status = '待主管簽核', updated_at = now()
  where id = p_case;
  perform public._dev_sign(p_case, 'sales', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', p_statement, null, '', p_user_agent);
  perform public._dev_event(p_case, '業務簽名', '填寫資料欄並簽名');
  if coalesce(p_face, false) then
    perform public._dev_event(p_case, '送主管簽核', '當面簽：' || (select display_name from public.profiles where id = p_supervisor_id));
  else
    perform public._dev_event(p_case, '送主管簽核', '以 LINE 通知 ' || (select display_name from public.profiles where id = p_supervisor_id));
    perform public._dev_notify(p_case, p_supervisor_id, '待主管簽核');
  end if;
  return '待主管簽核';
end;
$$;


-- ---------------------------------------------------------------------
-- 6. 單一開發案：圖面依版次、品項排序
-- ---------------------------------------------------------------------
create or replace function public.dev_get(p_case uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.dev_cases;
  v_dev boolean := public.me_is_dev();
begin
  if not public.me_can_view_dev(p_case) then
    raise exception '找不到這個開發案，或你沒有權限查看' using errcode = '42501';
  end if;
  select * into c from public.dev_cases where id = p_case;
  return jsonb_build_object(
    'case', (to_jsonb(c) - 'status') || jsonb_build_object('status', public._dev_shown_status(c.status),
             'sales_name', (select display_name from public.profiles where id = c.sales_id),
             'supervisor_name', (select display_name from public.profiles where id = c.supervisor_id),
             'created_by_name', (select display_name from public.profiles where id = c.created_by),
             'acked', exists (select 1 from public.dev_acks a where a.case_id = c.id and a.user_id = auth.uid())),
    'revisions', coalesce((select jsonb_agg(to_jsonb(r) - 'created_by' || jsonb_build_object('by_name', p.display_name)
                                            order by r.rev, r.item_no)
                           from public.dev_revisions r join public.profiles p on p.id = r.created_by where r.case_id = c.id), '[]'::jsonb),
    'signatures', coalesce((select jsonb_agg(jsonb_build_object(
                     'id', s.id, 'rev', s.rev, 'role', s.role, 'signer_id', s.signer_id, 'signer_name', p.display_name,
                     'operator_name', o.display_name, 'image_path', s.image_path, 'image_sha256', s.image_sha256,
                     'method', s.method, 'statement', s.statement, 'decision', s.decision, 'reason', s.reason,
                     'signed_at', s.signed_at, 'void', s.rev < c.rev) order by s.id)
                   from public.dev_signatures s join public.profiles p on p.id = s.signer_id join public.profiles o on o.id = s.operator_id
                   where s.case_id = c.id and (v_dev or s.role <> 'dev_cancel')), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('rev', e.rev, 'action', e.action, 'actor_name', p.display_name,
                     'note', e.note, 'at', e.created_at) order by e.id)
                   from public.dev_events e join public.profiles p on p.id = e.actor_id
                   where e.case_id = c.id and (v_dev or e.action <> '開發取消')), '[]'::jsonb),
    'files', case when v_dev or c.status <> '開發取消' then coalesce((select jsonb_agg(to_jsonb(f) order by f.id)
                   from public.dev_files f where f.case_id = c.id), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;


-- ---------------------------------------------------------------------
-- 7. 已簽認 PDF 登記（唯一鍵多了 item_no）
-- ---------------------------------------------------------------------
create or replace function public.dev_register_pdf(p_case uuid, p_path text, p_sha256 text, p_size integer)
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
  insert into public.dev_files (case_id, rev, kind, item_no, file_path, sha256, file_size, created_by)
  values (p_case, c.rev, 'signed_pdf', 0, p_path, p_sha256, p_size, auth.uid())
  on conflict (case_id, rev, kind, item_no) do nothing;
  return found;
end;
$$;


-- ---------------------------------------------------------------------
-- 8. 封存：每個品項的圖面都存到雲端硬碟
-- ---------------------------------------------------------------------
create or replace function public.dev_archive_list(p_token text, p_days integer default 30) returns jsonb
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
      -- 舊版自動備份程式用（第 1 個品項）
      'drawing_path', r.file_path, 'drawing_name', r.file_name, 'drawing_sha256', r.sha256,
      'drawings', (select jsonb_agg(jsonb_build_object('item_no', d.item_no, 'sample_name', d.sample_name,
                     'path', d.file_path, 'name', d.file_name, 'sha256', d.sha256) order by d.item_no)
                   from public.dev_revisions d where d.case_id = c.id and d.rev = c.rev)) x
    from public.dev_cases c
    join public.dev_files f on f.case_id = c.id and f.kind = 'signed_pdf' and f.rev = c.rev and f.file_path is not null
    join public.dev_revisions r on r.case_id = c.id and r.rev = c.rev and r.item_no = 1
    where c.archived_at is null and c.closed_at is not null
      and c.status in ('已簽認', '主管否決', '業務取消', '開發取消')
      and c.closed_at < now() - make_interval(days => greatest(coalesce(p_days, 30), 7))
    order by c.closed_at
    limit 20) t), '[]'::jsonb);
end;
$$;

drop function public.dev_archive_done(text, uuid, text, text, text, text);

-- p_drawings：[{item_no, sha256, drive_id}, …]，每個品項一筆。
-- 只有一個品項的案子也可以只給 p_drawing_sha256／p_drawing_drive_id（舊版自動備份程式）。
create function public.dev_archive_done(p_token text, p_case uuid, p_pdf_sha256 text, p_pdf_drive_id text,
                                        p_drawing_sha256 text default null, p_drawing_drive_id text default null,
                                        p_drawings jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c   public.dev_cases;
  f   public.dev_files;
  r   public.dev_revisions;
  v_n integer;
  v_d jsonb := p_drawings;
  d   jsonb;
begin
  if not public._dev_backup_token_ok(p_token) then
    raise exception '備份碼錯誤或已失效，請到「管理設定 → 系統」重新產生' using errcode = '28000';
  end if;
  select * into c from public.dev_cases where id = p_case for update;
  if not found or c.archived_at is not null or c.closed_at is null
     or c.closed_at >= now() - interval '7 days' then
    raise exception '這個開發案不需要封存' using errcode = '22023';
  end if;
  select * into f from public.dev_files where case_id = c.id and kind = 'signed_pdf' and rev = c.rev and item_no = 0;
  if f.id is null or f.file_path is null then
    raise exception '這個開發案還沒有結案 PDF' using errcode = '22023';
  end if;
  select count(*) into v_n from public.dev_revisions where case_id = c.id and rev = c.rev;
  if v_d is null then
    if v_n > 1 then
      raise exception '這個開發案有 % 個品項，請更新自動備份程式（backup/google-apps-script.js）', v_n using errcode = '22023';
    end if;
    v_d := jsonb_build_array(jsonb_build_object('item_no', 1, 'sha256', p_drawing_sha256, 'drive_id', p_drawing_drive_id));
  end if;
  if jsonb_typeof(v_d) <> 'array' or jsonb_array_length(v_d) <> v_n then
    raise exception '圖面數量和系統紀錄不符，沒有封存' using errcode = '22023';
  end if;
  if lower(coalesce(p_pdf_sha256, '')) <> f.sha256 then
    raise exception '雲端硬碟上的檔案和系統紀錄不符（SHA-256 不同），沒有封存' using errcode = '22023';
  end if;
  if char_length(coalesce(btrim(p_pdf_drive_id), '')) not between 10 and 200 then
    raise exception '缺少雲端硬碟檔案 ID' using errcode = '22023';
  end if;
  for r in select * from public.dev_revisions where case_id = c.id and rev = c.rev order by item_no loop
    d := null;
    select value into d from jsonb_array_elements(v_d) where (value->>'item_no')::integer = r.item_no limit 1;
    if d is null or lower(coalesce(d->>'sha256', '')) <> r.sha256 then
      raise exception '雲端硬碟上的檔案和系統紀錄不符（SHA-256 不同），沒有封存' using errcode = '22023';
    end if;
    if char_length(coalesce(btrim(d->>'drive_id'), '')) not between 10 and 200 then
      raise exception '缺少雲端硬碟檔案 ID' using errcode = '22023';
    end if;
  end loop;

  update public.dev_files set drive_file_id = btrim(p_pdf_drive_id), archived_at = now(), file_path = null where id = f.id;
  for r in select * from public.dev_revisions where case_id = c.id and rev = c.rev order by item_no loop
    d := null;
    select value into d from jsonb_array_elements(v_d) where (value->>'item_no')::integer = r.item_no limit 1;
    insert into public.dev_files (case_id, rev, kind, item_no, file_path, sha256, file_size, drive_file_id, archived_at)
    values (c.id, c.rev, 'drawing', r.item_no, null, r.sha256, r.file_size, btrim(d->>'drive_id'), now());
  end loop;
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
-- 9. 權限
-- ---------------------------------------------------------------------
revoke all on function public._dev_items_summary(uuid, smallint), public._dev_check_item(uuid, jsonb, integer),
  public.dev_create_case(uuid, uuid, text, text, text, date, text, jsonb),
  public.dev_revise(uuid, text, text, jsonb),
  public.dev_sales_sign(uuid, smallint, jsonb, uuid, boolean, text, text, text, text),
  public.dev_get(uuid), public.dev_register_pdf(uuid, text, text, integer),
  public.dev_archive_list(text, integer),
  public.dev_archive_done(text, uuid, text, text, text, text, jsonb)
from public, anon, authenticated;
grant execute on function
  public.dev_create_case(uuid, uuid, text, text, text, date, text, jsonb),
  public.dev_revise(uuid, text, text, jsonb),
  public.dev_sales_sign(uuid, smallint, jsonb, uuid, boolean, text, text, text, text),
  public.dev_get(uuid), public.dev_register_pdf(uuid, text, text, integer)
to authenticated;
grant execute on function public.dev_archive_list(text, integer),
  public.dev_archive_done(text, uuid, text, text, text, text, jsonb) to service_role;
grant execute on all functions in schema public to service_role;

notify pgrst, 'reload schema';
