-- =====================================================================
-- 032：新產品開發——先申請、同意後才製圖
--
-- 一般業務（內、外銷）：
--   業務填申請表 → 部門主管同意 → 開發主管同意並指派製圖人 → 開發部製圖上傳 → 業務簽名 → 部門主管簽名 → 已簽認
-- 高階主管：
--   開發部代填 → 開發主管同意並指派 → 開發部製圖上傳 → 該主管本人簽名 → 已簽認
-- 急件：
--   開發部直接建案（圖面已完成），流程和以前一樣。
--
-- 規則：
-- 1. 從申請到結案同一個單號、同一筆資料（dev_cases），業務看圖時不用重填。
-- 2. 前段的「同意／退回補資料／不同意」不用手寫簽名；圖面完成後才手寫簽名。
-- 3. 部門主管取自「部門與主管」（departments.manager_id），包含外銷；主管換人（例如請假代理）時，
--    還沒處理的案子改由新的主管處理，並用 LINE 通知。
-- 4. 自動跳過：申請人就是部門主管、部門主管就是開發主管、代填的人就是開發主管（同時選好製圖人）。
-- 5. 申請人就是部門主管時，圖面完成後只簽一次名（和高階主管相同）。
-- 6. 退回補資料後重新送出，直接回到退回的那一關；改了部門才重新從部門主管開始。
--
-- 既有的開發案不受影響（origin 是「開發部建案」）。
-- 執行方式：在 Supabase SQL Editor 執行一次（031 之後）；執行後重新部署 line-notify。
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. 資料表
-- ---------------------------------------------------------------------
alter table public.dev_cases
  add column origin           text not null default '開發部建案'
    constraint dev_cases_origin_check check (origin in ('業務申請', '高階主管代填', '開發部建案')),
  add column department_id    smallint references public.departments (id),   -- 業務申請：申請部門（決定部門主管）
  add column dept_approver_id uuid references public.profiles (id),           -- 同意申請的部門主管
  add column designer_id      uuid references public.profiles (id),           -- 製圖人（開發主管指派）
  add column plan_date        date,                                           -- 預計完成製圖日
  add column refs             jsonb not null default '[]'::jsonb              -- 參考照片、草圖：[{path, name}]，最多 5 個
    constraint dev_cases_refs_check check (jsonb_typeof(refs) = 'array' and jsonb_array_length(refs) <= 5),
  add column return_to        text                                            -- 退回補資料後要回到哪一關
    constraint dev_cases_return_to_check check (return_to in ('待部門主管同意', '待開發主管審核', '製圖中'));
create index dev_cases_department_idx on public.dev_cases (department_id) where department_id is not null;
comment on column public.dev_cases.sales_id is '提出的人：業務；高階主管代填時是那位主管';

alter table public.dev_cases drop constraint dev_cases_status_check;
alter table public.dev_cases add constraint dev_cases_status_check check (status in (
  '待部門主管同意', '待開發主管審核', '製圖中', '申請退回', '申請未通過', '申請撤回',
  '待業務確認', '待主管簽核', '待董事長批示', '已簽認', '退回修改', '主管否決', '業務取消', '開發取消'));

alter table public.dev_events drop constraint dev_events_action_check;
alter table public.dev_events add constraint dev_events_action_check check (action in (
  '申請', '代填申請', '部門主管同意', '開發主管同意', '退回補資料', '重新送出', '不同意', '撤回申請', '改派製圖人', '完成製圖',
  '建案', '同意機密聲明', '業務簽名', '送主管簽核', '改傳 LINE', '主管簽名', '主管否決',
  '董事長批示', '結案', '退回修改', '改版', '業務取消', '開發取消', '提醒'));

alter table public.dev_notifications drop constraint dev_notifications_kind_check;
alter table public.dev_notifications add constraint dev_notifications_kind_check check (kind in (
  '待部門主管同意', '待開發主管審核', '待製圖', '申請已同意', '申請退回', '申請未通過', '申請撤回', '待本人簽核',
  '待業務確認', '待主管簽核', '待董事長批示', '已簽認', '退回修改', '主管否決', '業務取消', '提醒'));


-- ---------------------------------------------------------------------
-- 2. 內部函式
-- ---------------------------------------------------------------------
-- 部門主管、開發主管（部門啟用中、主管帳號啟用中）
create function public._dev_dept_manager(p_department_id smallint) returns uuid
language sql stable security definer set search_path = ''
as $$
  select p.id from public.departments d join public.profiles p on p.id = d.manager_id
  where d.id = p_department_id and p.active
$$;
create function public._dev_manager() returns uuid
language sql stable security definer set search_path = ''
as $$
  select p.id from public.departments d join public.profiles p on p.id = d.manager_id
  where d.name = '開發部' and p.active
$$;

-- 圖面的負責人：製圖人；急件是建案的人
create function public._dev_owner(p_case uuid) returns uuid
language sql stable security definer set search_path = ''
as $$ select coalesce(designer_id, created_by) from public.dev_cases where id = p_case $$;

-- 通知別人（對象是自己時不通知，省 LINE 額度）
create function public._dev_notify_other(p_case uuid, p_recipient uuid, p_kind text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_recipient is distinct from auth.uid() then
    perform public._dev_notify(p_case, p_recipient, p_kind);
  end if;
end;
$$;

-- 圖面完成後是不是只要提出的人簽一次名（高階主管，或申請人就是部門主管）
create function public._dev_single_sign(p_case uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select c.origin = '高階主管代填'
                       or (c.origin = '業務申請' and public._dev_dept_manager(c.department_id) = c.sales_id)
                   from public.dev_cases c where c.id = p_case), false)
$$;

-- 檢查並存入申請表內容與參考檔案
create function public._dev_save_request(p_case uuid, p_form jsonb, p_refs jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c  public.dev_cases;
  f  jsonb := coalesce(p_form, '{}'::jsonb);
  v  jsonb := coalesce(p_refs, '[]'::jsonb);
  it jsonb;
begin
  select * into c from public.dev_cases where id = p_case;
  if char_length(btrim(coalesce(f->>'sample_name', ''))) not between 1 and 100 then
    raise exception '請填寫產品名稱（100 字以內）' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(f->>'func', ''))) = 0 then
    raise exception '請填寫產品功能描述' using errcode = '22023';
  end if;
  -- 高階主管提出的產品不一定有客戶，日期也可能還沒定
  if c.origin = '業務申請' then
    if char_length(btrim(coalesce(f->>'customer', ''))) = 0 then
      raise exception '請填寫客戶名稱' using errcode = '22023';
    end if;
    if nullif(f->>'use_date', '') is null then
      raise exception '請選擇預計使用（出貨）時間' using errcode = '22023';
    end if;
  end if;
  if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 5 then
    raise exception '參考照片或草圖最多 5 個' using errcode = '22023';
  end if;
  for it in select value from jsonb_array_elements(v) loop
    if coalesce(it->>'path', '') !~ ('^dev/' || p_case::text || '/ref-[A-Za-z0-9._-]{1,110}$')
       or char_length(btrim(coalesce(it->>'name', ''))) not between 1 and 200 then
      raise exception '參考檔案資訊不正確，請重新選擇' using errcode = '22023';
    end if;
  end loop;
  update public.dev_cases set
    sample_name = btrim(f->>'sample_name'), func = btrim(f->>'func'),
    customer = btrim(coalesce(f->>'customer', '')), contact = btrim(coalesce(f->>'contact', '')),
    phone = btrim(coalesce(f->>'phone', '')), mobile = btrim(coalesce(f->>'mobile', '')), fax = btrim(coalesce(f->>'fax', '')),
    project = btrim(coalesce(f->>'project', '')), site = btrim(coalesce(f->>'site', '')), qty = btrim(coalesce(f->>'qty', '')),
    is_sample = coalesce((f->>'is_sample')::boolean, true),
    quote_date = nullif(f->>'quote_date', '')::date, use_date = nullif(f->>'use_date', '')::date,
    refs = coalesce((select jsonb_agg(jsonb_build_object('path', value->>'path', 'name', btrim(value->>'name'))) from jsonb_array_elements(v)), '[]'::jsonb),
    updated_at = now()
  where id = p_case;
end;
$$;

-- 業務申請送到第一個要處理的關卡（可以跳過的就跳過），並通知
create function public._dev_start_gates(p_case uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  c      public.dev_cases;
  v_mgr  uuid;
  v_dev  uuid := public._dev_manager();
  v_to   text;
begin
  select * into c from public.dev_cases where id = p_case;
  v_mgr := public._dev_dept_manager(c.department_id);
  if v_mgr is null then
    raise exception '這個部門還沒有設定部門主管，請聯絡系統管理員' using errcode = '22023';
  end if;
  if v_dev is null then
    raise exception '開發部還沒有設定部門主管，請聯絡系統管理員' using errcode = '22023';
  end if;
  if v_mgr = c.sales_id or v_mgr = v_dev then
    v_to := '待開發主管審核';
    update public.dev_cases set status = v_to, return_to = null,
      dept_approver_id = case when v_mgr = c.sales_id then v_mgr end, updated_at = now() where id = p_case;
    -- 部門主管就是開發主管時，兩關合併：等他真的按下同意才記錄
    if v_mgr = c.sales_id then perform public._dev_event(p_case, '部門主管同意', '申請人就是部門主管，自動通過'); end if;
    perform public._dev_notify_other(p_case, v_dev, v_to);
  else
    v_to := '待部門主管同意';
    update public.dev_cases set status = v_to, return_to = null, dept_approver_id = null, updated_at = now() where id = p_case;
    perform public._dev_notify_other(p_case, v_mgr, v_to);
  end if;
  return v_to;
end;
$$;

-- 檢查並存入製圖人與預計完成日
create function public._dev_set_designer(p_case uuid, p_designer uuid, p_plan_date date) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_name text;
begin
  select display_name into v_name from public.profiles where id = p_designer and active and is_dev;
  if v_name is null then
    raise exception '請選擇製圖人（開發部同仁）' using errcode = '22023';
  end if;
  if p_plan_date is null then
    raise exception '請選擇預計完成日' using errcode = '22023';
  end if;
  if p_plan_date < (now() at time zone 'Asia/Taipei')::date then
    raise exception '預計完成日不能是過去的日期' using errcode = '22023';
  end if;
  update public.dev_cases set designer_id = p_designer, plan_date = p_plan_date, updated_at = now() where id = p_case;
  return '製圖：' || v_name || '，預計 ' || to_char(p_plan_date, 'YYYY/MM/DD') || ' 完成';
end;
$$;

-- 現在輪到我處理嗎（清單「待我處理」、分頁上的數字）
create function public._dev_my_turn(c public.dev_cases) returns boolean
language sql stable security definer set search_path = ''
as $$
  select case c.status
    when '待部門主管同意' then public._dev_dept_manager(c.department_id) = auth.uid()
    when '待開發主管審核' then public._dev_manager() = auth.uid()
    when '製圖中'       then c.designer_id = auth.uid()
    when '申請退回'     then case when c.origin = '業務申請' then c.sales_id else c.created_by end = auth.uid()
    when '待業務確認'   then c.sales_id = auth.uid()
    when '待主管簽核'   then c.supervisor_id = auth.uid() and not c.face_to_face
    when '待董事長批示' then public.me_is_chairman()
    when '退回修改'     then public.me_is_dev()
    else false end is true
$$;

-- 現在等誰（看板、單頁、提醒用）；null 表示等最高主管或開發部
create function public._dev_waiting_id(c public.dev_cases) returns uuid
language sql stable security definer set search_path = ''
as $$
  select case c.status
    when '待部門主管同意' then public._dev_dept_manager(c.department_id)
    when '待開發主管審核' then public._dev_manager()
    when '製圖中'       then c.designer_id
    when '申請退回'     then case when c.origin = '業務申請' then c.sales_id else c.created_by end
    when '待業務確認'   then c.sales_id
    when '待主管簽核'   then c.supervisor_id end
$$;


-- ---------------------------------------------------------------------
-- 3. 申請、審核、製圖
-- ---------------------------------------------------------------------
-- 建案前取得新 id：業務申請也要先上傳參考照片，所以開放給所有啟用中的帳號
create or replace function public.dev_new_case_id() returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.me_is_active() then
    raise exception '帳號尚未啟用或已停用' using errcode = '42501';
  end if;
  return gen_random_uuid();
end;
$$;

-- 送出申請。p_for 有值＝開發部代那位高階主管填表（不經過部門主管）。
-- 代填的人就是開發主管時，要同時選好製圖人與預計完成日，直接開始製圖。
create function public.dev_request(
  p_id uuid, p_department_id smallint, p_form jsonb, p_refs jsonb default '[]'::jsonb,
  p_for uuid default null, p_designer uuid default null, p_plan_date date default null
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_day   date := (now() at time zone 'Asia/Taipei')::date;
  v_seq   integer;
  v_no    text;
  v_note  text;
  v_dev   uuid := public._dev_manager();
begin
  if not public.me_is_active() then
    raise exception '帳號尚未啟用或已停用' using errcode = '42501';
  end if;
  if p_id is null or exists (select 1 from public.dev_cases where id = p_id) then
    raise exception '開發案編號無效，請重新整理後再試' using errcode = '22023';
  end if;
  if p_for is not null then
    if not (public.me_is_dev() or public.me_is_dev_manager()) then
      raise exception '只有開發部可以代填申請' using errcode = '42501';
    end if;
    if not exists (select 1 from public.profiles where id = p_for and active) then
      raise exception '請選擇提出的主管' using errcode = '22023';
    end if;
    if v_dev is null then
      raise exception '開發部還沒有設定部門主管，請聯絡系統管理員' using errcode = '22023';
    end if;
  elsif not exists (select 1 from public.departments where id = p_department_id and active) then
    raise exception '請選擇你的部門' using errcode = '22023';
  end if;

  insert into public.dev_counters (day, last) values (v_day, 1)
  on conflict (day) do update set last = public.dev_counters.last + 1
  returning last into v_seq;
  v_no := 'DEV-' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, 3, '0');

  insert into public.dev_cases (id, case_no, status, origin, created_by, sales_id, department_id, sample_name)
  values (p_id, v_no, case when p_for is null then '待部門主管同意' else '待開發主管審核' end,
          case when p_for is null then '業務申請' else '高階主管代填' end,
          auth.uid(), coalesce(p_for, auth.uid()), case when p_for is null then p_department_id end, '（填寫中）');
  perform public._dev_save_request(p_id, p_form, p_refs);

  if p_for is null then
    perform public._dev_event(p_id, '申請', (select name from public.departments where id = p_department_id));
    perform public._dev_start_gates(p_id);
  else
    perform public._dev_event(p_id, '代填申請', '代 ' || (select display_name from public.profiles where id = p_for) || ' 提出');
    if v_dev = auth.uid() then
      v_note := public._dev_set_designer(p_id, p_designer, p_plan_date);
      update public.dev_cases set status = '製圖中' where id = p_id;
      perform public._dev_event(p_id, '開發主管同意', v_note);
      perform public._dev_notify_other(p_id, p_designer, '待製圖');
    else
      perform public._dev_notify_other(p_id, v_dev, '待開發主管審核');
    end if;
  end if;
  return v_no;
end;
$$;

-- 審核：部門主管、開發主管按「同意／退回補資料／不同意」（不用手寫簽名）。
-- 製圖中：開發部可以退回補資料，開發主管可以停止開發（不同意）。
create function public.dev_review(p_case uuid, p_decision text, p_note text default '',
                                  p_designer uuid default null, p_plan_date date default null) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  c         public.dev_cases;
  v_note    text := '';
  v_applier uuid;
begin
  c := public._dev_lock(p_case, array['待部門主管同意', '待開發主管審核', '製圖中']);
  if p_decision is null or p_decision not in ('同意', '退回補資料', '不同意') then
    raise exception '請選擇同意、退回補資料或不同意' using errcode = '22023';
  end if;
  if c.status = '待部門主管同意' and public._dev_dept_manager(c.department_id) is distinct from auth.uid() then
    raise exception '只有這個部門的部門主管可以審核' using errcode = '42501';
  elsif c.status = '待開發主管審核' and not public.me_is_dev_manager() then
    raise exception '只有開發部主管可以審核' using errcode = '42501';
  elsif c.status = '製圖中' then
    if p_decision = '同意' then
      raise exception '這個開發案已經同意，正在製圖' using errcode = '22023';
    elsif p_decision = '不同意' and not public.me_is_dev_manager() then
      raise exception '只有開發部主管可以停止開發' using errcode = '42501';
    elsif not (public.me_is_dev() or public.me_is_dev_manager()) then
      raise exception '只有開發部可以退回補資料' using errcode = '42501';
    end if;
  end if;
  v_applier := case when c.origin = '業務申請' then c.sales_id else c.created_by end;

  if p_decision = '同意' then
    if c.status = '待部門主管同意' then
      update public.dev_cases set status = '待開發主管審核', dept_approver_id = auth.uid(), updated_at = now() where id = p_case;
      perform public._dev_event(p_case, '部門主管同意', btrim(coalesce(p_note, '')));
      perform public._dev_notify_other(p_case, public._dev_manager(), '待開發主管審核');
      return '待開發主管審核';
    end if;
    v_note := public._dev_set_designer(p_case, p_designer, p_plan_date);
    if c.origin = '業務申請' and c.dept_approver_id is null then
      update public.dev_cases set dept_approver_id = auth.uid() where id = p_case;
      perform public._dev_event(p_case, '部門主管同意', '部門主管就是開發主管，兩關合併審核');
    end if;
    update public.dev_cases set status = '製圖中', return_to = null where id = p_case;
    perform public._dev_event(p_case, '開發主管同意', v_note || case when btrim(coalesce(p_note, '')) <> '' then '；' || btrim(p_note) else '' end);
    perform public._dev_notify_other(p_case, p_designer, '待製圖');
    if v_applier <> p_designer then perform public._dev_notify_other(p_case, v_applier, '申請已同意'); end if;
    return '製圖中';
  end if;

  v_note := public._dev_reason(p_note);
  if p_decision = '退回補資料' then
    update public.dev_cases set status = '申請退回', return_to = c.status, updated_at = now() where id = p_case;
    perform public._dev_event(p_case, '退回補資料', v_note);
    perform public._dev_notify_other(p_case, v_applier, '申請退回');
    return '申請退回';
  end if;
  update public.dev_cases set status = '申請未通過', closed_at = now(), updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '不同意', v_note);
  perform public._dev_notify_other(p_case, v_applier, '申請未通過');
  if c.designer_id is not null and c.designer_id <> v_applier then perform public._dev_notify_other(p_case, c.designer_id, '申請未通過'); end if;
  return '申請未通過';
end;
$$;

-- 補資料後重新送出：回到退回的那一關；改了部門就重新從部門主管開始
create function public.dev_resubmit(p_case uuid, p_department_id smallint, p_form jsonb, p_refs jsonb default '[]'::jsonb) returns text
language plpgsql security definer set search_path = ''
as $$
declare c public.dev_cases;
begin
  c := public._dev_lock(p_case, array['申請退回']);
  if c.origin = '業務申請' then
    if c.sales_id <> auth.uid() then
      raise exception '只有申請人可以補資料' using errcode = '42501';
    end if;
    if not exists (select 1 from public.departments where id = p_department_id and active) then
      raise exception '請選擇你的部門' using errcode = '22023';
    end if;
  elsif not public.me_is_dev() and not public.me_is_dev_manager() then
    raise exception '只有開發部可以補資料' using errcode = '42501';
  end if;
  perform public._dev_save_request(p_case, p_form, p_refs);
  if c.origin = '業務申請' and (c.department_id is distinct from p_department_id or c.return_to = '待部門主管同意') then
    update public.dev_cases set department_id = p_department_id, designer_id = null, plan_date = null where id = p_case;
    perform public._dev_event(p_case, '重新送出', (select name from public.departments where id = p_department_id));
    return public._dev_start_gates(p_case);
  end if;
  update public.dev_cases set status = c.return_to, return_to = null where id = p_case;
  perform public._dev_event(p_case, '重新送出', '');
  if c.return_to = '製圖中' then perform public._dev_notify_other(p_case, c.designer_id, '待製圖');
  else perform public._dev_notify_other(p_case, public._dev_manager(), '待開發主管審核'); end if;
  return c.return_to;
end;
$$;

-- 撤回申請：圖面完成前，申請人（代填的案子是開發部）可以撤回；不用簽名，要寫原因
create function public.dev_withdraw(p_case uuid, p_reason text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  c        public.dev_cases;
  v_reason text := public._dev_reason(p_reason);
begin
  c := public._dev_lock(p_case, array['待部門主管同意', '待開發主管審核', '製圖中', '申請退回']);
  if not (c.sales_id = auth.uid() or (c.origin = '高階主管代填' and (public.me_is_dev() or public.me_is_dev_manager()))) then
    raise exception '只有申請人可以撤回' using errcode = '42501';
  end if;
  update public.dev_cases set status = '申請撤回', closed_at = now(), updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '撤回申請', v_reason);
  -- 已經指派製圖人才通知，免得白畫
  if c.designer_id is not null then perform public._dev_notify_other(p_case, c.designer_id, '申請撤回'); end if;
  return '申請撤回';
end;
$$;

-- 開發主管改派製圖人或改預計完成日
create function public.dev_assign(p_case uuid, p_designer uuid, p_plan_date date) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c      public.dev_cases;
  v_note text;
begin
  c := public._dev_lock(p_case, array['製圖中']);
  if not public.me_is_dev_manager() then
    raise exception '只有開發部主管可以改派' using errcode = '42501';
  end if;
  v_note := public._dev_set_designer(p_case, p_designer, p_plan_date);
  perform public._dev_event(p_case, '改派製圖人', v_note);
  if p_designer is distinct from c.designer_id then perform public._dev_notify_other(p_case, p_designer, '待製圖'); end if;
end;
$$;

-- 圖面完成：上傳第 1 版圖面，送提出的人看圖簽名（p_items 和 dev_create_case 相同）
create function public.dev_submit_drawing(
  p_case uuid, p_func text, p_drawing_no text, p_init_drawing text, p_quote_done date, p_dev_note text, p_items jsonb
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  c   public.dev_cases;
  it  jsonb;
  v_n integer;
  i   integer := 0;
  v_box jsonb := '{"x":0.08,"y":0.64,"w":0.19,"h":0.18,"grid":false}'::jsonb;
begin
  c := public._dev_lock(p_case, array['製圖中']);
  if not public.me_is_dev() then
    raise exception '只有開發部可以上傳圖面' using errcode = '42501';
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
    perform public._dev_check_item(p_case, it, i);
  end loop;
  if (select count(distinct value->>'file_path') from jsonb_array_elements(p_items)) <> v_n then
    raise exception '每個品項要上傳自己的圖面' using errcode = '22023';
  end if;
  i := 0;
  for it in select value from jsonb_array_elements(p_items) loop
    i := i + 1;
    insert into public.dev_revisions (case_id, rev, item_no, sample_name, file_path, file_name, sha256, file_size, stamp_box, note, created_by)
    values (p_case, c.rev, i, btrim(it->>'sample_name'), it->>'file_path', btrim(it->>'file_name'), lower(it->>'sha256'),
            (it->>'file_size')::integer, coalesce(it->'stamp_box', v_box), '初版', auth.uid());
  end loop;
  update public.dev_cases set
    sample_name = public._dev_items_summary(p_case, c.rev), stamp_box = coalesce(p_items->0->'stamp_box', v_box),
    func = coalesce(nullif(btrim(coalesce(p_func, '')), ''), func),
    drawing_no = btrim(coalesce(p_drawing_no, '')), init_drawing = btrim(coalesce(p_init_drawing, '')),
    quote_done = p_quote_done, dev_note = btrim(coalesce(p_dev_note, '')),
    designer_id = coalesce(designer_id, auth.uid()), updated_at = now()
  where id = p_case;
  perform public._dev_event(p_case, '完成製圖', case when v_n > 1 then v_n || ' 個品項，' else '' end || '送出簽名');
  return public._dev_send_for_sign(p_case);
end;
$$;

-- 圖面（新圖或改版）完成後送出簽名：一般送業務；只要簽一次名的直接送本人以主管身分簽
create function public._dev_send_for_sign(p_case uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  c     public.dev_cases;
  v_one boolean := public._dev_single_sign(p_case);
begin
  update public.dev_cases set status = case when v_one then '待主管簽核' else '待業務確認' end,
    supervisor_id = case when v_one then sales_id end, face_to_face = false, decision = null, need_chair = false, updated_at = now()
  where id = p_case returning * into c;
  perform public._dev_notify_other(p_case, c.sales_id, case when v_one then '待本人簽核' else '待業務確認' end);
  return c.status;
end;
$$;


-- ---------------------------------------------------------------------
-- 4. 既有函式：配合申請流程調整（急件的規則不變）
-- ---------------------------------------------------------------------
-- 改版：重新送簽時，只要簽一次名的案子直接回到本人
create or replace function public.dev_revise(p_case uuid, p_note text, p_drawing_no text, p_items jsonb)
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

  update public.dev_cases set rev = rev + 1, drawing_no = btrim(coalesce(p_drawing_no, drawing_no)), updated_at = now()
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
  perform public._dev_event(p_case, '改版', v_note || '；舊版簽名作廢，重新送出簽名');
  return public._dev_send_for_sign(p_case);
end;
$$;

-- 業務簽名：申請流程的案子由系統帶出部門主管（不看 p_supervisor_id）；急件照舊由業務選開發簽核主管
create or replace function public.dev_sales_sign(
  p_case uuid, p_rev smallint, p_form jsonb, p_supervisor_id uuid, p_face boolean,
  p_sig_path text, p_sig_sha256 text, p_statement text, p_user_agent text default ''
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r     public.dev_cases;
  f     jsonb := coalesce(p_form, '{}'::jsonb);
  v_sup uuid;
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
  if r.origin = '業務申請' then
    v_sup := public._dev_dept_manager(r.department_id);
    if v_sup is null then
      raise exception '這個部門還沒有設定部門主管，請聯絡系統管理員' using errcode = '22023';
    end if;
  else
    v_sup := p_supervisor_id;
    if not exists (select 1 from public.profiles where id = v_sup and active and is_dev_approver) then
      raise exception '請選擇主管' using errcode = '22023';
    end if;
  end if;

  update public.dev_cases set
    customer = btrim(f->>'customer'), contact = btrim(coalesce(f->>'contact', '')),
    phone = btrim(coalesce(f->>'phone', '')), mobile = btrim(coalesce(f->>'mobile', '')), fax = btrim(coalesce(f->>'fax', '')),
    project = btrim(coalesce(f->>'project', '')), site = btrim(coalesce(f->>'site', '')), qty = btrim(coalesce(f->>'qty', '')),
    is_sample = coalesce((f->>'is_sample')::boolean, true),
    func = btrim(f->>'func'),
    quote_date = nullif(f->>'quote_date', '')::date, use_date = (f->>'use_date')::date,
    supervisor_id = v_sup, face_to_face = coalesce(p_face, false),
    status = '待主管簽核', updated_at = now()
  where id = p_case;
  perform public._dev_sign(p_case, 'sales', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', p_statement, null, '', p_user_agent);
  perform public._dev_event(p_case, '業務簽名', '填寫資料欄並簽名');
  if coalesce(p_face, false) then
    perform public._dev_event(p_case, '送主管簽核', '當面簽：' || (select display_name from public.profiles where id = v_sup));
  else
    perform public._dev_event(p_case, '送主管簽核', '以 LINE 通知 ' || (select display_name from public.profiles where id = v_sup));
    perform public._dev_notify(p_case, v_sup, '待主管簽核');
  end if;
  return '待主管簽核';
end;
$$;

-- 主管簽名：申請流程的主管不必另外打開「開發簽核主管」；通知圖面負責人
create or replace function public.dev_supervisor_sign(
  p_case uuid, p_rev smallint, p_decision text, p_reason text, p_need_chair boolean,
  p_sig_path text, p_sig_sha256 text, p_statement text, p_user_agent text default ''
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_face boolean;
  v_status text;
  v_reason text := '';
  v_owner uuid := public._dev_owner(p_case);
begin
  r := public._dev_lock(p_case, array['待主管簽核']);
  v_face := r.face_to_face and r.sales_id = auth.uid();
  if not (r.supervisor_id = auth.uid() or v_face) then
    raise exception '只有業務選的主管可以簽核' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = r.supervisor_id and active and (is_dev_approver or r.origin <> '開發部建案')) then
    raise exception '這位主管已不是開發簽核主管，請聯絡系統管理員' using errcode = '22023';
  end if;
  if p_rev is distinct from r.rev then
    raise exception '圖面已經改版，請重新整理後再確認' using errcode = '22023';
  end if;
  if p_decision is null or p_decision not in ('同意開發', '否決') then
    raise exception '請選擇同意開發或否決' using errcode = '22023';
  end if;
  if p_decision = '否決' then v_reason := public._dev_reason(p_reason); end if;

  perform public._dev_sign(p_case, 'supervisor', r.supervisor_id, p_sig_path, p_sig_sha256,
    case when v_face then '當面簽' else '本人手機' end, p_statement, p_decision, v_reason, p_user_agent);
  if p_decision = '否決' then
    v_status := '主管否決';
    update public.dev_cases set status = v_status, decision = p_decision, need_chair = false,
      closed_at = now(), updated_at = now() where id = p_case;
    perform public._dev_event(p_case, '主管否決', '否決：' || v_reason || case when v_face then '（當面簽）' else '' end, r.supervisor_id);
    perform public._dev_notify(p_case, v_owner, '主管否決');
    if r.sales_id <> r.supervisor_id then perform public._dev_notify(p_case, r.sales_id, '主管否決'); end if;
  elsif coalesce(p_need_chair, false) then
    if not exists (select 1 from public.profiles where active and is_chairman) then
      raise exception '系統還沒有設定董事長帳號，請聯絡系統管理員' using errcode = '22023';
    end if;
    v_status := '待董事長批示';
    update public.dev_cases set status = v_status, decision = p_decision, need_chair = true, updated_at = now() where id = p_case;
    perform public._dev_event(p_case, '主管簽名', '同意開發，需董事長批示' || case when v_face then '（當面簽）' else '' end, r.supervisor_id);
    insert into public.dev_notifications (case_id, recipient_id, kind)
      select p_case, p.id, '待董事長批示' from public.profiles p where p.active and p.is_chairman;
  else
    v_status := '已簽認';
    update public.dev_cases set status = v_status, decision = p_decision, need_chair = false,
      closed_at = now(), updated_at = now() where id = p_case;
    perform public._dev_event(p_case, '主管簽名', '同意開發' || case when v_face then '（當面簽）' else '' end, r.supervisor_id);
    perform public._dev_event(p_case, '結案', '已簽認，可交工固製作', r.supervisor_id);
    perform public._dev_notify(p_case, v_owner, '已簽認');
  end if;
  update public.dev_cases set face_to_face = false where id = p_case;
  return v_status;
end;
$$;

create or replace function public.dev_chair_sign(
  p_case uuid, p_rev smallint, p_note text, p_sig_path text, p_sig_sha256 text, p_user_agent text default ''
) returns text
language plpgsql security definer set search_path = ''
as $$
declare r public.dev_cases;
begin
  r := public._dev_lock(p_case, array['待董事長批示']);
  if not public.me_is_chairman() then
    raise exception '只有董事長可以批示' using errcode = '42501';
  end if;
  if p_rev is distinct from r.rev then
    raise exception '圖面已經改版，請重新整理後再確認' using errcode = '22023';
  end if;
  if char_length(coalesce(p_note, '')) > 500 then
    raise exception '批示最多 500 字' using errcode = '22023';
  end if;
  perform public._dev_sign(p_case, 'chair', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', '董事長批示', null, btrim(coalesce(p_note, '')), p_user_agent);
  update public.dev_cases set status = '已簽認', closed_at = now(), updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '董事長批示', coalesce(nullif(btrim(p_note), ''), '已批示'));
  perform public._dev_event(p_case, '結案', '已簽認，可交工固製作');
  perform public._dev_notify(p_case, public._dev_owner(p_case), '已簽認');
  return '已簽認';
end;
$$;

create or replace function public.dev_return(p_case uuid, p_reason text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_reason text := public._dev_reason(p_reason);
  v_by uuid;
begin
  r := public._dev_lock(p_case, array['待業務確認', '待主管簽核']);
  if r.status = '待業務確認' then
    if r.sales_id <> auth.uid() then
      raise exception '只有這個開發案的業務可以退回' using errcode = '42501';
    end if;
    v_by := auth.uid();
  else
    if not (r.supervisor_id = auth.uid() or (r.face_to_face and r.sales_id = auth.uid())) then
      raise exception '只有業務選的主管可以退回' using errcode = '42501';
    end if;
    v_by := r.supervisor_id;
    if r.sales_id <> r.supervisor_id then perform public._dev_notify(p_case, r.sales_id, '退回修改'); end if;
  end if;
  update public.dev_cases set status = '退回修改', face_to_face = false, updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '退回修改', v_reason, v_by);
  perform public._dev_notify(p_case, public._dev_owner(p_case), '退回修改');
  return '退回修改';
end;
$$;

create or replace function public.dev_sales_cancel(p_case uuid, p_reason text, p_sig_path text, p_sig_sha256 text, p_user_agent text default '')
returns text language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_reason text := public._dev_reason(p_reason);
begin
  r := public._dev_lock(p_case, array['待業務確認', '退回修改']);
  if r.sales_id <> auth.uid() then
    raise exception '只有這個開發案的業務可以取消' using errcode = '42501';
  end if;
  perform public._dev_sign(p_case, 'sales_cancel', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', '本人確認取消此開發。', null, v_reason, p_user_agent);
  update public.dev_cases set status = '業務取消', closed_at = now(), updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '業務取消', v_reason);
  perform public._dev_notify(p_case, public._dev_owner(p_case), '業務取消');
  return '業務取消';
end;
$$;

-- 提醒：開發部可以提醒任何一關；申請人可以提醒別人處理自己的案子（同一案 12 小時一次）
create or replace function public.dev_remind(p_case uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_to uuid;
  v_by text;
begin
  r := public._dev_lock(p_case, array['待部門主管同意', '待開發主管審核', '製圖中', '申請退回', '待業務確認', '待主管簽核', '待董事長批示']);
  v_to := public._dev_waiting_id(r);
  if public.me_is_dev() or public.me_is_dev_manager() then
    v_by := '開發手動提醒';
  elsif r.sales_id = auth.uid() and r.status <> '待業務確認' then
    v_by := case when r.origin = '高階主管代填' then '主管手動提醒' else '業務手動提醒' end;
  else
    raise exception '只有開發部或這個案子的業務可以提醒' using errcode = '42501';
  end if;
  if v_to = auth.uid() then
    raise exception '這個案子正在等你處理，不用提醒' using errcode = '22023';
  end if;
  if exists (select 1 from public.dev_events where case_id = p_case and action = '提醒' and created_at > now() - interval '12 hours') then
    raise exception '12 小時內已經提醒過了' using errcode = '22023';
  end if;
  if v_to is not null then
    perform public._dev_notify(p_case, v_to, '提醒');
  elsif r.status = '待董事長批示' then
    insert into public.dev_notifications (case_id, recipient_id, kind)
      select p_case, p.id, '提醒' from public.profiles p where p.active and p.is_chairman;
  else
    raise exception '目前沒有可以提醒的人，請聯絡系統管理員設定部門主管' using errcode = '22023';
  end if;
  perform public._dev_event(p_case, '提醒', v_by);
  return (select display_name from public.profiles where id = v_to);
end;
$$;


-- ---------------------------------------------------------------------
-- 5. 部門主管換人：還沒處理的案子改由新主管處理，並用 LINE 通知
-- ---------------------------------------------------------------------
create function public._dev_manager_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.manager_id is null or new.manager_id is not distinct from old.manager_id then return null; end if;
  -- 圖面等部門主管簽名（當面簽進行中的不動）
  update public.dev_cases set supervisor_id = new.manager_id
  where department_id = new.id and origin = '業務申請' and status = '待主管簽核'
    and supervisor_id = old.manager_id and sales_id <> old.manager_id and not face_to_face;
  perform public._dev_notify(c.id, new.manager_id, c.status)
  from public.dev_cases c
  where (c.status = '待部門主管同意' and c.department_id = new.id)
     or (c.status = '待開發主管審核' and new.name = '開發部')
     or (c.status = '待主管簽核' and c.origin = '業務申請' and c.department_id = new.id
         and c.supervisor_id = new.manager_id and c.sales_id <> new.manager_id and not c.face_to_face);
  return null;
end;
$$;
create trigger departments_dev_manager_changed after update of manager_id on public.departments
  for each row execute function public._dev_manager_changed();


-- ---------------------------------------------------------------------
-- 6. 讀取
-- ---------------------------------------------------------------------
create or replace function public.me_can_view_dev(p_case uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.me_is_active() and exists (
    select 1 from public.dev_cases c
    where c.id = p_case
      and (public.me_is_dev()
           or public.me_is_dev_manager()
           or c.sales_id = auth.uid()
           or c.supervisor_id = auth.uid()
           or c.dept_approver_id = auth.uid()
           or public._dev_dept_manager(c.department_id) = auth.uid()
           or exists (select 1 from public.dev_signatures s where s.case_id = c.id and s.signer_id = auth.uid())
           or (public.me_is_chairman() and c.need_chair)))
$$;

create or replace function public._dev_shown_status(p_status text) returns text
language sql stable security definer set search_path = ''
as $$ select case when p_status = '開發取消' and not (public.me_is_dev() or public.me_is_dev_manager()) then '已結案' else p_status end $$;

create or replace function public.dev_list() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.me_is_active() then
    raise exception '帳號尚未啟用或已停用' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'case_no', c.case_no, 'status', public._dev_shown_status(c.status), 'rev', c.rev, 'origin', c.origin,
      'sample_name', c.sample_name, 'sales_id', c.sales_id, 'sales_name', sp.display_name,
      'supervisor_id', c.supervisor_id, 'supervisor_name', su.display_name, 'need_chair', c.need_chair,
      'designer_name', de.display_name, 'plan_date', c.plan_date, 'department', d.name,
      'has_drawing', exists (select 1 from public.dev_revisions r where r.case_id = c.id),
      'dept_ok', c.dept_approver_id is not null, 'my_turn', public._dev_my_turn(c),
      'use_date', c.use_date, 'created_at', c.created_at, 'updated_at', c.updated_at, 'closed_at', c.closed_at,
      'waiting_since', (select max(e.created_at) from public.dev_events e
                         where e.case_id = c.id and e.action not in ('同意機密聲明', '提醒')),
      'signed', (select jsonb_agg(distinct s.role) from public.dev_signatures s where s.case_id = c.id and s.rev = c.rev
                   and (public.me_is_dev() or s.role <> 'dev_cancel'))
    ) order by c.updated_at desc)
    from public.dev_cases c
    join public.profiles sp on sp.id = c.sales_id
    left join public.profiles su on su.id = c.supervisor_id
    left join public.profiles de on de.id = c.designer_id
    left join public.departments d on d.id = c.department_id
    where public.me_can_view_dev(c.id)), '[]'::jsonb);
end;
$$;

create or replace function public.dev_get(p_case uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.dev_cases;
  v_dev boolean := public.me_is_dev() or public.me_is_dev_manager();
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
             'designer_name', (select display_name from public.profiles where id = c.designer_id),
             'dept_approver_name', (select display_name from public.profiles where id = c.dept_approver_id),
             'dept_manager_name', (select display_name from public.profiles where id = public._dev_dept_manager(c.department_id)),
             'department', (select name from public.departments where id = c.department_id),
             'waiting_name', (select display_name from public.profiles where id = public._dev_waiting_id(c)),
             'my_turn', public._dev_my_turn(c), 'single_sign', public._dev_single_sign(c.id),
             'has_drawing', exists (select 1 from public.dev_revisions r where r.case_id = c.id),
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

-- 可選的人：多了 designers（製圖人）。前端也用這個欄位判斷資料庫是否已經執行 032。
create or replace function public.dev_people() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.me_is_active() then
    raise exception '帳號尚未啟用或已停用' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'approvers', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', display_name) order by display_name)
                           from public.profiles where active and is_dev_approver), '[]'::jsonb),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', display_name) order by display_name)
                       from public.profiles where active and not is_dev), '[]'::jsonb),
    'designers', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', display_name) order by display_name)
                       from public.profiles where active and is_dev), '[]'::jsonb));
end;
$$;

create or replace function public.dev_todo_count() returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.dev_cases c where public.me_is_active() and public._dev_my_turn(c)
$$;


-- ---------------------------------------------------------------------
-- 7. 檔案權限：申請前可以先上傳參考照片（檔名 ref- 開頭）；補資料、製圖中也能上傳
-- ---------------------------------------------------------------------
create or replace function public.me_can_upload_dev(p_name text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_case uuid := public._dev_path_case(p_name);
  v_file text := split_part(p_name, '/', 3);
  c public.dev_cases;
begin
  if v_case is null or not public.me_is_active() then return false; end if;
  select * into c from public.dev_cases where id = v_case;
  if not found then
    return public.me_is_dev() or v_file like 'ref-%';   -- 建案、申請前先上傳
  end if;
  if v_file like 'ref-%' then
    return c.status = '申請退回' and (c.sales_id = auth.uid() or public.me_is_dev() or public.me_is_dev_manager());
  end if;
  if c.status = '製圖中' then return public.me_is_dev() and v_file like 'drawing-%'; end if;
  if c.status not in ('待業務確認', '待主管簽核', '待董事長批示', '退回修改')
     and not (c.status in ('已簽認', '主管否決', '業務取消', '開發取消') and v_file like 'signed-%') then
    return false;                                         -- 結案後只能補上已簽認 PDF
  end if;
  return public.me_is_dev()
      or c.sales_id = auth.uid()
      or c.supervisor_id = auth.uid()
      or (c.status = '待董事長批示' and public.me_is_chairman())
      or (v_file like 'signed-%' and public.me_can_view_dev(v_case));
end;
$$;


-- ---------------------------------------------------------------------
-- 8. 管理看板與匯出
-- ---------------------------------------------------------------------
create or replace function public.dev_dashboard(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_from timestamptz := coalesce(p_from, date '2000-01-01')::timestamp at time zone 'Asia/Taipei';
  v_to   timestamptz := (coalesce(p_to, date '2999-12-31') + 1)::timestamp at time zone 'Asia/Taipei';
  v_apply text[] := array['待部門主管同意', '待開發主管審核', '申請退回'];
  v_open  text[] := array['待部門主管同意', '待開發主管審核', '申請退回', '製圖中', '待業務確認', '待主管簽核', '待董事長批示', '退回修改'];
  v_dead  text[] := array['業務取消', '開發取消', '主管否決', '申請未通過', '申請撤回'];
begin
  if not (public.me_is_dcc() or public.me_is_dev_manager()) then
    raise exception '只有文管與開發部主管可以看新產品開發看板' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
        'total', count(*),
        'open', count(*) filter (where status = any (v_open)),
        'applying', count(*) filter (where status = any (v_apply)),
        'drawing', count(*) filter (where status = '製圖中'),
        'returned', count(*) filter (where status = '退回修改'),
        'signed', count(*) filter (where status = '已簽認'),
        'vetoed', count(*) filter (where status = '主管否決'),
        'refused', count(*) filter (where status = '申請未通過'),
        'withdrawn', count(*) filter (where status = '申請撤回'),
        'sales_cancel', count(*) filter (where status = '業務取消'),
        'dev_cancel', count(*) filter (where status = '開發取消'),
        'revised', count(*) filter (where rev > 1),
        'archived', count(*) filter (where archived_at is not null))
      from public.dev_cases where created_at >= v_from and created_at < v_to),
    -- 申請（或急件建案）到已簽認的時間（小時）
    'speed', (select jsonb_build_object('n', count(*),
        'avg_hours', round((avg(extract(epoch from closed_at - created_at)) / 3600)::numeric, 1),
        'median_hours', round((percentile_cont(0.5) within group (order by extract(epoch from closed_at - created_at)) / 3600)::numeric, 1))
      from public.dev_cases where status = '已簽認' and created_at >= v_from and created_at < v_to),
    'waiting', coalesce((select jsonb_agg(w order by w->>'since') from (
        select jsonb_build_object('id', c.id, 'case_no', c.case_no, 'sample_name', c.sample_name, 'status', c.status,
               'sales_name', sp.display_name,
               'waiting_for', coalesce((select display_name from public.profiles where id = public._dev_waiting_id(c)),
                                       case c.status when '待董事長批示' then '董事長' when '待部門主管同意' then '（未設定部門主管）' else '開發部' end),
               'since', (select max(e.created_at) from public.dev_events e where e.case_id = c.id and e.action not in ('同意機密聲明', '提醒'))) w
        from public.dev_cases c join public.profiles sp on sp.id = c.sales_id
        where c.status = any (v_open)) t), '[]'::jsonb),
    'by_sales', coalesce((select jsonb_agg(x order by (x->>'total')::int desc, x->>'name') from (
        select jsonb_build_object('name', p.display_name, 'total', count(*),
               'signed', count(*) filter (where c.status = '已簽認'),
               'open', count(*) filter (where c.status = any (v_open)),
               'cancelled', count(*) filter (where c.status = any (v_dead))) x
        from public.dev_cases c join public.profiles p on p.id = c.sales_id
        where c.created_at >= v_from and c.created_at < v_to
        group by p.display_name) t), '[]'::jsonb),
    'reasons', coalesce((select jsonb_agg(x order by (x->>'n')::int desc) from (
        select jsonb_build_object('action', e.action, 'note', left(e.note, 60), 'n', count(*)) x
        from public.dev_events e join public.dev_cases c on c.id = e.case_id
        where e.action in ('退回補資料', '不同意', '撤回申請', '退回修改', '主管否決', '業務取消', '開發取消')
          and c.created_at >= v_from and c.created_at < v_to
        group by e.action, left(e.note, 60)
        order by count(*) desc limit 12) t), '[]'::jsonb)
  );
end;
$$;

create or replace function public.dev_export(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_from timestamptz := coalesce(p_from, date '2000-01-01')::timestamp at time zone 'Asia/Taipei';
  v_to   timestamptz := (coalesce(p_to, date '2999-12-31') + 1)::timestamp at time zone 'Asia/Taipei';
begin
  if not (public.me_is_dcc() or public.me_is_dev_manager()) then
    raise exception '只有文管與開發部主管可以匯出' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      '單號', c.case_no, '來源', c.origin, '樣品名稱', c.sample_name, '狀態', c.status, '版次', c.rev,
      '業務', sp.display_name, '申請部門', d.name, '主管', su.display_name, '客戶名稱', c.customer, '工程名稱', c.project,
      '預計數量', c.qty, '預計使用（出貨）時間', c.use_date, '圖號', c.drawing_no,
      '製圖人', de.display_name, '預計完成製圖日', c.plan_date,
      '建案時間', to_char(c.created_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI'),
      '部門主管同意時間', (select to_char(max(e.created_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_events e where e.case_id = c.id and e.action = '部門主管同意'),
      '開發主管同意時間', (select to_char(max(e.created_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_events e where e.case_id = c.id and e.action = '開發主管同意'),
      '完成製圖時間', (select to_char(min(r.created_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_revisions r where r.case_id = c.id),
      '業務簽名時間', (select to_char(max(s.signed_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_signatures s where s.case_id = c.id and s.rev = c.rev and s.role = 'sales'),
      '主管簽名時間', (select to_char(max(s.signed_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_signatures s where s.case_id = c.id and s.rev = c.rev and s.role = 'supervisor'),
      '結案時間', to_char(c.closed_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI'),
      '退回／否決／取消原因', (select e.note from public.dev_events e where e.case_id = c.id
                              and e.action in ('退回補資料', '不同意', '撤回申請', '退回修改', '主管否決', '業務取消', '開發取消') order by e.id desc limit 1)
    ) order by c.created_at)
    from public.dev_cases c join public.profiles sp on sp.id = c.sales_id left join public.profiles su on su.id = c.supervisor_id
    left join public.profiles de on de.id = c.designer_id left join public.departments d on d.id = c.department_id
    where c.created_at >= v_from and c.created_at < v_to), '[]'::jsonb);
end;
$$;


-- ---------------------------------------------------------------------
-- 9. LINE 通知：reason 依通知種類帶出對應的說明
-- ---------------------------------------------------------------------
create or replace function public.claim_dev_notifications(p_limit integer default 20)
returns table (id bigint, kind text, line_user_id text, case_no text, sample_name text, sales_name text, reason text)
language sql security definer set search_path = ''
as $$
  with picked as (
    select n.id from public.dev_notifications n
    where n.sent_at is null and n.attempts < 3
      and (n.last_attempt_at is null or n.last_attempt_at < now() - interval '1 minute')
    order by n.id limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update skip locked
  ), claimed as (
    update public.dev_notifications n set attempts = n.attempts + 1, last_attempt_at = now()
    from picked where n.id = picked.id
    returning n.id, n.kind, n.recipient_id, n.case_id
  )
  select c.id, c.kind, p.line_user_id, d.case_no, d.sample_name, s.display_name,
         (select e.note from public.dev_events e where e.case_id = d.id
            and e.action = any (case c.kind
              when '申請已同意' then array['開發主管同意']
              when '待製圖' then array['開發主管同意', '改派製圖人']
              when '申請退回' then array['退回補資料']
              when '申請未通過' then array['不同意']
              when '申請撤回' then array['撤回申請']
              else array['退回修改', '主管否決', '業務取消'] end)
          order by e.id desc limit 1)
  from claimed c
  join public.profiles p on p.id = c.recipient_id
  join public.dev_cases d on d.id = c.case_id
  join public.profiles s on s.id = d.sales_id
  order by c.id
$$;


-- 刪除帳號：被指派為製圖人的帳號也算有紀錄（其他和 027 相同）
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
  select (select count(*) from public.dev_cases where p_user_id in (created_by, sales_id)
              or supervisor_id = p_user_id or designer_id = p_user_id or dept_approver_id = p_user_id)
       + (select count(*) from public.dev_events where actor_id = p_user_id)
       + (select count(*) from public.dev_signatures where p_user_id in (signer_id, operator_id))
    into v_history;
  if v_history > 0 then
    raise exception '% 已有新產品開發紀錄，不能刪除（紀錄要對得到人）。要讓他不能再使用，請關閉「啟用帳號」', v_name using errcode = 'P0001';
  end if;

  delete from public.notifications where recipient_id = p_user_id;
  delete from public.dev_notifications where recipient_id = p_user_id;
  delete from auth.users where id = p_user_id;   -- profiles 會一起刪除
  return v_name;
end;
$$;


-- ---------------------------------------------------------------------
-- 10. 權限：內部函式不開放；新的對外函式只給登入者
-- ---------------------------------------------------------------------
revoke all on function
  public._dev_dept_manager(smallint), public._dev_manager(), public._dev_owner(uuid), public._dev_notify_other(uuid, uuid, text),
  public._dev_single_sign(uuid), public._dev_save_request(uuid, jsonb, jsonb), public._dev_start_gates(uuid),
  public._dev_set_designer(uuid, uuid, date), public._dev_my_turn(public.dev_cases), public._dev_waiting_id(public.dev_cases),
  public._dev_send_for_sign(uuid), public._dev_manager_changed(),
  public.dev_request(uuid, smallint, jsonb, jsonb, uuid, uuid, date),
  public.dev_review(uuid, text, text, uuid, date),
  public.dev_resubmit(uuid, smallint, jsonb, jsonb),
  public.dev_withdraw(uuid, text),
  public.dev_assign(uuid, uuid, date),
  public.dev_submit_drawing(uuid, text, text, text, date, text, jsonb)
from public, anon, authenticated;
grant execute on function
  public.dev_request(uuid, smallint, jsonb, jsonb, uuid, uuid, date),
  public.dev_review(uuid, text, text, uuid, date),
  public.dev_resubmit(uuid, smallint, jsonb, jsonb),
  public.dev_withdraw(uuid, text),
  public.dev_assign(uuid, uuid, date),
  public.dev_submit_drawing(uuid, text, text, text, date, text, jsonb)
to authenticated;
grant execute on all functions in schema public to service_role;

notify pgrst, 'reload schema';
commit;
