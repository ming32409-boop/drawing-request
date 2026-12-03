-- =====================================================================
-- 025：開發確認（產品修改、樣品開發紀錄表＋圖面簽認）
--
-- 流程：開發建案（上傳圖面、設計簽名）→ 業務同意機密聲明、填資料欄、手寫簽名
--       → 業務選主管（當面簽或 LINE）→ 主管同意開發／否決（偶爾送董事長批示）→ 已簽認
--       退回修改 → 開發改版（版次 +1，舊版簽名自動失效）→ 重新簽
--       業務取消（業務可見）、開發取消（只有開發部看得到；其他人只看到「已結案」）
--
-- 原則（同本專案其他資料表）：
--   - 前端不能直接讀寫這些資料表，一律透過下方函式；函式內檢查角色與目前狀態。
--   - 簽名、紀錄、機密聲明只能新增，不能修改或刪除（舊版簽名用「版次」判斷是否失效）。
--   - 圖面、簽名圖檔、已簽認 PDF 放 Supabase Storage（下一步 026 建立），這裡只記路徑與 SHA-256。
--   - 不動既有的申請單資料表與通知；開發確認的 LINE 通知另用 dev_notifications。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（024 之後）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 角色：開發部、開發簽核主管、董事長（系統管理員在管理設定打開）
-- ---------------------------------------------------------------------
alter table public.profiles
  add column is_dev          boolean not null default false,   -- 開發部：建案、改版、取消
  add column is_dev_approver boolean not null default false,   -- 開發簽核主管：業一經理、業二經理、總經理
  add column is_chairman     boolean not null default false;   -- 董事長：主管勾「需董事長批示」時簽
comment on column public.profiles.is_dev is '開發部（可建立開發案、改版、取消）';
comment on column public.profiles.is_dev_approver is '開發確認的簽核主管（業務選擇的主管）';
comment on column public.profiles.is_chairman is '董事長（開發確認需董事長批示時簽）';

grant select (is_dev, is_dev_approver, is_chairman) on public.profiles to authenticated;
grant update (is_dev, is_dev_approver, is_chairman) on public.profiles to authenticated;

create function public.me_is_dev() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select p.active and p.is_dev from public.profiles p where p.id = auth.uid()), false) $$;

create function public.me_is_chairman() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((select p.active and p.is_chairman from public.profiles p where p.id = auth.uid()), false) $$;

-- 開發部主管：「部門與主管」裡開發部的部門主管（看板用）
create function public.me_is_dev_manager() returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.me_is_active() and exists (
    select 1 from public.departments d where d.name = '開發部' and d.manager_id = auth.uid())
$$;


-- ---------------------------------------------------------------------
-- 2. 資料表
-- ---------------------------------------------------------------------
create table public.dev_cases (
  id            uuid primary key default gen_random_uuid(),
  case_no       text not null unique
                constraint dev_cases_case_no_check check (case_no ~ '^DEV-[0-9]{8}-[0-9]{3,}$'),
  status        text not null default '待業務確認'
                constraint dev_cases_status_check check (status in (
                  '待業務確認', '待主管簽核', '待董事長批示', '已簽認',
                  '退回修改', '主管否決', '業務取消', '開發取消')),
  rev           smallint not null default 1 constraint dev_cases_rev_check check (rev between 1 and 99),
  created_by    uuid not null references public.profiles (id),
  sales_id      uuid not null references public.profiles (id),
  supervisor_id uuid references public.profiles (id),        -- 業務選的主管（送簽時決定，改版後清空）
  face_to_face  boolean not null default false,              -- 主管是否當面在業務手機上簽
  -- 資料欄（業務填；開發建案時可先填樣品名稱、產品功能描述）
  sample_name   text not null constraint dev_cases_sample_name_check check (char_length(btrim(sample_name)) between 1 and 100),
  func          text not null default '' constraint dev_cases_func_check check (char_length(func) <= 1000),
  customer      text not null default '' constraint dev_cases_customer_check check (char_length(customer) <= 100),
  contact       text not null default '' constraint dev_cases_contact_check check (char_length(contact) <= 50),
  phone         text not null default '' constraint dev_cases_phone_check check (char_length(phone) <= 30),
  mobile        text not null default '' constraint dev_cases_mobile_check check (char_length(mobile) <= 30),
  fax           text not null default '' constraint dev_cases_fax_check check (char_length(fax) <= 30),
  project       text not null default '' constraint dev_cases_project_check check (char_length(project) <= 100),
  site          text not null default '' constraint dev_cases_site_check check (char_length(site) <= 100),
  qty           text not null default '' constraint dev_cases_qty_check check (char_length(qty) <= 50),
  is_sample     boolean not null default true,
  quote_date    date,                                         -- 預計報價時間
  use_date      date,                                         -- 預計使用（出貨）時間
  -- 開發欄（開發填）
  drawing_no    text not null default '' constraint dev_cases_drawing_no_check check (char_length(drawing_no) <= 60),
  init_drawing  text not null default '' constraint dev_cases_init_drawing_check check (char_length(init_drawing) <= 100),
  quote_done    date,                                         -- 報價完成時間
  dev_note      text not null default '' constraint dev_cases_dev_note_check check (char_length(dev_note) <= 500),
  -- 簽名框在圖面上的位置（0～1 的比例）；grid=true 表示圖面上沒有章，系統要畫框
  stamp_box     jsonb not null default '{"x":0.08,"y":0.64,"w":0.19,"h":0.18,"grid":false}'::jsonb
                constraint dev_cases_stamp_box_check check (
                  jsonb_typeof(stamp_box->'x') = 'number' and jsonb_typeof(stamp_box->'y') = 'number'
                  and jsonb_typeof(stamp_box->'w') = 'number' and jsonb_typeof(stamp_box->'h') = 'number'
                  and (stamp_box->>'x')::numeric between 0 and 1 and (stamp_box->>'y')::numeric between 0 and 1
                  and (stamp_box->>'w')::numeric between 0.02 and 1 and (stamp_box->>'h')::numeric between 0.02 and 1),
  -- 主管評估
  decision      text constraint dev_cases_decision_check check (decision in ('同意開發', '否決')),
  need_chair    boolean not null default false,
  closed_at     timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
comment on table public.dev_cases is '開發案（產品修改、樣品開發紀錄表）；只能透過 dev_* 函式讀寫';
create index dev_cases_status_idx on public.dev_cases (status, updated_at desc);
create index dev_cases_sales_idx on public.dev_cases (sales_id, updated_at desc);
create index dev_cases_supervisor_idx on public.dev_cases (supervisor_id) where supervisor_id is not null;

-- 圖面版本：每一版一筆，記錄檔案位置與 SHA-256（簽名綁定版次）
create table public.dev_revisions (
  id          bigint generated always as identity primary key,
  case_id     uuid not null references public.dev_cases (id),
  rev         smallint not null,
  file_path   text not null constraint dev_revisions_path_check check (file_path ~ '^dev/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  file_name   text not null constraint dev_revisions_name_check check (char_length(btrim(file_name)) between 1 and 200),
  sha256      text not null constraint dev_revisions_sha_check check (sha256 ~ '^[0-9a-f]{64}$'),
  file_size   integer not null constraint dev_revisions_size_check check (file_size between 1 and 20971520),
  note        text not null default '' constraint dev_revisions_note_check check (char_length(note) <= 500),
  created_by  uuid not null references public.profiles (id),
  created_at  timestamptz not null default now(),
  unique (case_id, rev)
);

-- 手寫簽名（只能新增）。role：設計、業務、主管、董事長、業務取消、開發取消
create table public.dev_signatures (
  id            bigint generated always as identity primary key,
  case_id       uuid not null references public.dev_cases (id),
  rev           smallint not null,
  role          text not null constraint dev_signatures_role_check check (role in (
                  'design', 'sales', 'supervisor', 'chair', 'sales_cancel', 'dev_cancel')),
  signer_id     uuid not null references public.profiles (id),   -- 簽名的人（當面簽時是主管本人）
  operator_id   uuid not null references public.profiles (id),   -- 操作的帳號（當面簽時是業務）
  image_path    text not null constraint dev_signatures_path_check check (image_path ~ '^dev/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  image_sha256  text not null constraint dev_signatures_sha_check check (image_sha256 ~ '^[0-9a-f]{64}$'),
  method        text not null default '本人手機' constraint dev_signatures_method_check check (method in ('本人手機', '當面簽')),
  statement     text not null default '' constraint dev_signatures_statement_check check (char_length(statement) <= 200),
  decision      text constraint dev_signatures_decision_check check (decision in ('同意開發', '否決')),
  reason        text not null default '' constraint dev_signatures_reason_check check (char_length(reason) <= 500),
  user_agent    text not null default '' constraint dev_signatures_ua_check check (char_length(user_agent) <= 300),
  signed_at     timestamptz not null default now()
);
create index dev_signatures_case_idx on public.dev_signatures (case_id, rev);

-- 操作紀錄（只能新增）
create table public.dev_events (
  id         bigint generated always as identity primary key,
  case_id    uuid not null references public.dev_cases (id),
  rev        smallint not null,
  action     text not null constraint dev_events_action_check check (action in (
               '建案', '同意機密聲明', '業務簽名', '送主管簽核', '改傳 LINE', '主管簽名', '主管否決',
               '董事長批示', '結案', '退回修改', '改版', '業務取消', '開發取消', '提醒')),
  actor_id   uuid not null references public.profiles (id),
  note       text not null default '' constraint dev_events_note_check check (char_length(note) <= 600),
  created_at timestamptz not null default now()
);
create index dev_events_case_idx on public.dev_events (case_id, id);

-- 機密圖面管制通知：業務每個開發案同意一次（只能新增）
create table public.dev_acks (
  case_id    uuid not null references public.dev_cases (id),
  user_id    uuid not null references public.profiles (id),
  rev        smallint not null,
  statement  text not null,
  created_at timestamptz not null default now(),
  primary key (case_id, user_id)
);

-- 檔案清單：圖面以外的檔案（簽名圖檔在 dev_signatures；這裡放已簽認 PDF 與封存位置）
create table public.dev_files (
  id            bigint generated always as identity primary key,
  case_id       uuid not null references public.dev_cases (id),
  rev           smallint not null,
  kind          text not null constraint dev_files_kind_check check (kind in ('signed_pdf')),
  file_path     text constraint dev_files_path_check check (file_path ~ '^dev/[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  sha256        text not null constraint dev_files_sha_check check (sha256 ~ '^[0-9a-f]{64}$'),
  file_size     integer not null,
  drive_file_id text,                 -- 封存到 Google 雲端硬碟後的檔案 ID（Supabase 上的檔案可刪除省空間）
  archived_at   timestamptz,
  created_at    timestamptz not null default now()
);

-- LINE 通知待發清單（和申請單的 notifications 分開，避免影響既有通知）
create table public.dev_notifications (
  id              bigint generated always as identity primary key,
  case_id         uuid not null references public.dev_cases (id),
  recipient_id    uuid not null references public.profiles (id),
  kind            text not null constraint dev_notifications_kind_check check (kind in (
                    '待業務確認', '待主管簽核', '待董事長批示', '已簽認', '退回修改', '主管否決', '業務取消', '提醒')),
  created_at      timestamptz not null default now(),
  sent_at         timestamptz,
  error           text,
  attempts        smallint not null default 0,
  last_attempt_at timestamptz
);
create index dev_notifications_unsent_idx on public.dev_notifications (id) where sent_at is null;

create table public.dev_counters (
  day   date primary key,
  last  integer not null
);


-- ---------------------------------------------------------------------
-- 3. 內部函式
-- ---------------------------------------------------------------------
create function public._dev_event(p_case uuid, p_action text, p_note text default '', p_actor uuid default null)
returns void language sql security definer set search_path = ''
as $$
  insert into public.dev_events (case_id, rev, action, actor_id, note)
  select c.id, c.rev, p_action, coalesce(p_actor, auth.uid()), left(coalesce(p_note, ''), 600)
  from public.dev_cases c where c.id = p_case
$$;

create function public._dev_notify(p_case uuid, p_recipient uuid, p_kind text)
returns void language sql security definer set search_path = ''
as $$
  insert into public.dev_notifications (case_id, recipient_id, kind)
  select p_case, p.id, p_kind from public.profiles p where p.id = p_recipient and p.active
$$;

create function public._dev_sign(p_case uuid, p_role text, p_signer uuid, p_path text, p_sha text,
                                 p_method text default '本人手機', p_statement text default '',
                                 p_decision text default null, p_reason text default '', p_ua text default '')
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if p_path is null or p_sha is null then
    raise exception '缺少手寫簽名' using errcode = '22023';
  end if;
  if p_path !~ ('^dev/' || p_case::text || '/') then
    raise exception '簽名檔案位置不正確' using errcode = '22023';
  end if;
  insert into public.dev_signatures (case_id, rev, role, signer_id, operator_id, image_path, image_sha256,
                                     method, statement, decision, reason, user_agent)
  select c.id, c.rev, p_role, p_signer, auth.uid(), p_path, lower(p_sha),
         p_method, left(coalesce(p_statement, ''), 200), p_decision, left(coalesce(p_reason, ''), 500), left(coalesce(p_ua, ''), 300)
  from public.dev_cases c where c.id = p_case;
end;
$$;

-- 鎖定案件並檢查狀態；回傳整列
create function public._dev_lock(p_case uuid, p_states text[])
returns public.dev_cases language plpgsql security definer set search_path = ''
as $$
declare r public.dev_cases;
begin
  if not public.me_is_active() then
    raise exception '帳號尚未啟用或已停用' using errcode = '42501';
  end if;
  select * into r from public.dev_cases where id = p_case for update;
  if not found then
    raise exception '找不到這個開發案' using errcode = '22023';
  end if;
  if not (r.status = any (p_states)) then
    raise exception '這個開發案目前狀態為「%」，不能執行這個動作', r.status using errcode = '22023';
  end if;
  return r;
end;
$$;

create function public._dev_reason(p_reason text) returns text
language plpgsql immutable set search_path = ''
as $$
begin
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception '請填寫原因' using errcode = '22023';
  end if;
  if char_length(btrim(p_reason)) > 500 then
    raise exception '原因最多 500 字' using errcode = '22023';
  end if;
  return btrim(p_reason);
end;
$$;


-- ---------------------------------------------------------------------
-- 4. 對外函式（前端用 supabase.rpc 呼叫）
-- ---------------------------------------------------------------------

-- 預先取得新案件 id（前端要先把圖面、簽名上傳到 dev/<id>/ 再建案）
create function public.dev_new_case_id() returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.me_is_dev() then
    raise exception '只有開發部可以建立開發案' using errcode = '42501';
  end if;
  return gen_random_uuid();
end;
$$;

-- 開發建案：圖面第 1 版＋設計簽名，通知業務
create function public.dev_create_case(
  p_id uuid, p_sales_id uuid, p_sample_name text, p_func text,
  p_drawing_no text, p_init_drawing text, p_quote_done date, p_dev_note text, p_stamp_box jsonb,
  p_file_path text, p_file_name text, p_sha256 text, p_file_size integer,
  p_sig_path text, p_sig_sha256 text, p_user_agent text default ''
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_day  date := (now() at time zone 'Asia/Taipei')::date;
  v_seq  integer;
  v_no   text;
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
  if char_length(btrim(coalesce(p_sample_name, ''))) = 0 then
    raise exception '請填寫樣品名稱' using errcode = '22023';
  end if;
  if p_file_path is null or p_file_path !~ ('^dev/' || p_id::text || '/') then
    raise exception '請先上傳圖面' using errcode = '22023';
  end if;

  insert into public.dev_counters (day, last) values (v_day, 1)
  on conflict (day) do update set last = public.dev_counters.last + 1
  returning last into v_seq;
  v_no := 'DEV-' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, 3, '0');

  insert into public.dev_cases (id, case_no, created_by, sales_id, sample_name, func,
                                drawing_no, init_drawing, quote_done, dev_note, stamp_box)
  values (p_id, v_no, auth.uid(), p_sales_id, btrim(p_sample_name), btrim(coalesce(p_func, '')),
          btrim(coalesce(p_drawing_no, '')), btrim(coalesce(p_init_drawing, '')), p_quote_done,
          btrim(coalesce(p_dev_note, '')), coalesce(p_stamp_box, '{"x":0.08,"y":0.64,"w":0.19,"h":0.18,"grid":false}'::jsonb));
  insert into public.dev_revisions (case_id, rev, file_path, file_name, sha256, file_size, note, created_by)
  values (p_id, 1, p_file_path, btrim(p_file_name), lower(p_sha256), p_file_size, '初版', auth.uid());
  perform public._dev_sign(p_id, 'design', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', '設計簽名', null, '', p_user_agent);
  perform public._dev_event(p_id, '建案', '設計簽名，送業務確認');
  perform public._dev_notify(p_id, p_sales_id, '待業務確認');
  return v_no;
end;
$$;

-- 業務同意機密圖面管制通知（同一案只記一次）
create function public.dev_ack(p_case uuid, p_statement text)
returns void language plpgsql security definer set search_path = ''
as $$
declare r public.dev_cases;
begin
  r := public._dev_lock(p_case, array['待業務確認']);
  if r.sales_id <> auth.uid() then
    raise exception '只有這個開發案的業務需要同意' using errcode = '42501';
  end if;
  insert into public.dev_acks (case_id, user_id, rev, statement)
  values (p_case, auth.uid(), r.rev, left(coalesce(p_statement, ''), 200))
  on conflict (case_id, user_id) do nothing;
  if found then perform public._dev_event(p_case, '同意機密聲明', p_statement); end if;
end;
$$;

-- 業務填資料欄＋手寫簽名，並選主管（當面簽或傳 LINE）
create function public.dev_sales_sign(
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
  if char_length(btrim(coalesce(f->>'sample_name', ''))) = 0 then
    raise exception '請填寫樣品名稱' using errcode = '22023';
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
    sample_name = btrim(f->>'sample_name'), func = btrim(f->>'func'),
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

-- 當面簽改成傳 LINE（主管不在旁邊）
create function public.dev_send_to_supervisor(p_case uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare r public.dev_cases;
begin
  r := public._dev_lock(p_case, array['待主管簽核']);
  if r.sales_id <> auth.uid() then
    raise exception '只有這個開發案的業務可以傳給主管' using errcode = '42501';
  end if;
  if not r.face_to_face then
    raise exception '已經用 LINE 通知過主管' using errcode = '22023';
  end if;
  update public.dev_cases set face_to_face = false, updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '改傳 LINE', '以 LINE 通知 ' || (select display_name from public.profiles where id = r.supervisor_id));
  perform public._dev_notify(p_case, r.supervisor_id, '待主管簽核');
end;
$$;

-- 主管簽名：本人手機，或當面簽（由業務的帳號操作，簽名人是主管）
create function public.dev_supervisor_sign(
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
begin
  r := public._dev_lock(p_case, array['待主管簽核']);
  v_face := r.face_to_face and r.sales_id = auth.uid();
  if not (r.supervisor_id = auth.uid() or v_face) then
    raise exception '只有業務選的主管可以簽核' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = r.supervisor_id and active and is_dev_approver) then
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
    perform public._dev_notify(p_case, r.created_by, '主管否決');
    perform public._dev_notify(p_case, r.sales_id, '主管否決');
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
    perform public._dev_notify(p_case, r.created_by, '已簽認');
  end if;
  update public.dev_cases set face_to_face = false where id = p_case;
  return v_status;
end;
$$;

-- 董事長批示
create function public.dev_chair_sign(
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
  perform public._dev_notify(p_case, r.created_by, '已簽認');
  return '已簽認';
end;
$$;

-- 退回修改：業務（簽名前）或主管（含當面簽時由業務帳號操作）
create function public.dev_return(p_case uuid, p_reason text)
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
    perform public._dev_notify(p_case, r.sales_id, '退回修改');
  end if;
  update public.dev_cases set status = '退回修改', face_to_face = false, updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '退回修改', v_reason, v_by);
  perform public._dev_notify(p_case, r.created_by, '退回修改');
  return '退回修改';
end;
$$;

-- 開發改版：版次 +1，舊版簽名自動失效（簽名的版次小於案件版次），重新送業務
create function public.dev_revise(
  p_case uuid, p_note text, p_drawing_no text, p_stamp_box jsonb,
  p_file_path text, p_file_name text, p_sha256 text, p_file_size integer,
  p_sig_path text, p_sig_sha256 text, p_user_agent text default ''
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_note text;
begin
  r := public._dev_lock(p_case, array['退回修改']);
  if not public.me_is_dev() then
    raise exception '只有開發部可以改版' using errcode = '42501';
  end if;
  if char_length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception '請填寫修改說明' using errcode = '22023';
  end if;
  v_note := left(btrim(p_note), 500);
  if p_file_path is null or p_file_path !~ ('^dev/' || p_case::text || '/') then
    raise exception '請先上傳修改後的圖面' using errcode = '22023';
  end if;
  update public.dev_cases set rev = rev + 1, status = '待業務確認', supervisor_id = null, face_to_face = false,
    decision = null, need_chair = false,
    drawing_no = btrim(coalesce(p_drawing_no, drawing_no)), stamp_box = coalesce(p_stamp_box, stamp_box), updated_at = now()
  where id = p_case;
  insert into public.dev_revisions (case_id, rev, file_path, file_name, sha256, file_size, note, created_by)
  values (p_case, r.rev + 1, p_file_path, btrim(p_file_name), lower(p_sha256), p_file_size, v_note, auth.uid());
  perform public._dev_sign(p_case, 'design', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', '設計簽名', null, '', p_user_agent);
  perform public._dev_event(p_case, '改版', v_note || '；舊版簽名作廢，送業務重新確認');
  perform public._dev_notify(p_case, r.sales_id, '待業務確認');
  return '待業務確認';
end;
$$;

-- 業務取消（原因必填＋手寫簽名）
create function public.dev_sales_cancel(p_case uuid, p_reason text, p_sig_path text, p_sig_sha256 text, p_user_agent text default '')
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
  perform public._dev_notify(p_case, r.created_by, '業務取消');
  return '業務取消';
end;
$$;

-- 開發取消：只有開發部能用；不通知業務（業務那邊只看到「已結案」）
create function public.dev_dev_cancel(p_case uuid, p_reason text, p_sig_path text, p_sig_sha256 text, p_user_agent text default '')
returns text language plpgsql security definer set search_path = ''
as $$
declare v_reason text := public._dev_reason(p_reason);
begin
  perform public._dev_lock(p_case, array['待業務確認', '待主管簽核', '待董事長批示', '退回修改']);
  if not public.me_is_dev() then
    raise exception '只有開發部可以取消開發案' using errcode = '42501';
  end if;
  perform public._dev_sign(p_case, 'dev_cancel', auth.uid(), p_sig_path, p_sig_sha256, '本人手機', '開發課確認取消此開發。', null, v_reason, p_user_agent);
  update public.dev_cases set status = '開發取消', face_to_face = false, closed_at = now(), updated_at = now() where id = p_case;
  perform public._dev_event(p_case, '開發取消', v_reason);
  return '開發取消';
end;
$$;

-- 開發手動提醒目前該簽的人（12 小時內只能提醒一次，省 LINE 額度）
create function public.dev_remind(p_case uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_to uuid;
begin
  r := public._dev_lock(p_case, array['待業務確認', '待主管簽核', '待董事長批示']);
  if not public.me_is_dev() then
    raise exception '只有開發部可以提醒' using errcode = '42501';
  end if;
  if exists (select 1 from public.dev_events where case_id = p_case and action = '提醒' and created_at > now() - interval '12 hours') then
    raise exception '12 小時內已經提醒過了' using errcode = '22023';
  end if;
  if r.status = '待業務確認' then v_to := r.sales_id;
  elsif r.status = '待主管簽核' then v_to := r.supervisor_id;
  end if;
  if v_to is not null then
    perform public._dev_notify(p_case, v_to, '提醒');
  else
    insert into public.dev_notifications (case_id, recipient_id, kind)
      select p_case, p.id, '提醒' from public.profiles p where p.active and p.is_chairman;
  end if;
  perform public._dev_event(p_case, '提醒', '開發手動提醒');
  return (select display_name from public.profiles where id = v_to);
end;
$$;


-- ---------------------------------------------------------------------
-- 5. 讀取（前端只能透過函式讀；開發取消對開發部以外的人顯示成「已結案」）
-- ---------------------------------------------------------------------
-- 目前登入者能不能看這個開發案
create function public.me_can_view_dev(p_case uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select public.me_is_active() and exists (
    select 1 from public.dev_cases c
    where c.id = p_case
      and (public.me_is_dev()
           or c.sales_id = auth.uid()
           or c.supervisor_id = auth.uid()
           or exists (select 1 from public.dev_signatures s where s.case_id = c.id and s.signer_id = auth.uid())
           or (public.me_is_chairman() and c.need_chair)))
$$;

-- 顯示用狀態
create function public._dev_shown_status(p_status text) returns text
language sql stable security definer set search_path = ''
as $$ select case when p_status = '開發取消' and not public.me_is_dev() then '已結案' else p_status end $$;

-- 清單：開發部看全部；業務看自己的；主管看送給自己或自己簽過的；董事長看需批示的
create function public.dev_list() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.me_is_active() then
    raise exception '帳號尚未啟用或已停用' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'case_no', c.case_no, 'status', public._dev_shown_status(c.status), 'rev', c.rev,
      'sample_name', c.sample_name, 'sales_id', c.sales_id, 'sales_name', sp.display_name,
      'supervisor_id', c.supervisor_id, 'supervisor_name', su.display_name, 'need_chair', c.need_chair,
      'use_date', c.use_date, 'created_at', c.created_at, 'updated_at', c.updated_at, 'closed_at', c.closed_at,
      'waiting_since', (select max(e.created_at) from public.dev_events e
                         where e.case_id = c.id and e.action not in ('同意機密聲明', '提醒')),
      'signed', (select jsonb_agg(distinct s.role) from public.dev_signatures s where s.case_id = c.id and s.rev = c.rev
                   and (public.me_is_dev() or s.role <> 'dev_cancel'))
    ) order by c.updated_at desc)
    from public.dev_cases c
    join public.profiles sp on sp.id = c.sales_id
    left join public.profiles su on su.id = c.supervisor_id
    where public.me_can_view_dev(c.id)), '[]'::jsonb);
end;
$$;

-- 單一開發案：資料、各版圖面、簽名（含是否已失效）、紀錄、機密聲明
create function public.dev_get(p_case uuid) returns jsonb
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
    'revisions', coalesce((select jsonb_agg(to_jsonb(r) - 'created_by' || jsonb_build_object('by_name', p.display_name) order by r.rev)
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

-- 業務以前填過的客戶（帶入用）
create function public.dev_my_customers() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(x order by x->>'customer'), '[]'::jsonb) from (
    select distinct on (c.customer) jsonb_build_object('customer', c.customer, 'contact', c.contact,
           'phone', c.phone, 'mobile', c.mobile, 'fax', c.fax) x
    from public.dev_cases c
    where c.sales_id = auth.uid() and c.customer <> '' and public.me_is_active()
    order by c.customer, c.updated_at desc) t
$$;

-- 可選的人：業務（建案用）、開發簽核主管（業務選主管用）
create function public.dev_people() returns jsonb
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
                       from public.profiles where active and not is_dev), '[]'::jsonb));
end;
$$;

-- 待辦數（分頁上的數字）
create function public.dev_todo_count() returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.dev_cases c
  where public.me_is_active() and (
    (c.status = '待業務確認' and c.sales_id = auth.uid())
    or (c.status = '待主管簽核' and c.supervisor_id = auth.uid() and not c.face_to_face)
    or (c.status = '待董事長批示' and public.me_is_chairman())
    or (c.status = '退回修改' and public.me_is_dev()))
$$;


-- ---------------------------------------------------------------------
-- 6. 管理看板（文管、開發部主管）：重點數字、卡在誰那裡、匯出
-- ---------------------------------------------------------------------
create function public.dev_dashboard(p_from date default null, p_to date default null) returns jsonb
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
        'dev_cancel', count(*) filter (where status = '開發取消'))
      from public.dev_cases where created_at >= v_from and created_at < v_to),
    'waiting', coalesce((select jsonb_agg(w order by w->>'since') from (
        select jsonb_build_object('id', c.id, 'case_no', c.case_no, 'sample_name', c.sample_name, 'status', c.status,
               'sales_name', sp.display_name,
               'waiting_for', case c.status when '待業務確認' then sp.display_name when '待主管簽核' then su.display_name
                              when '待董事長批示' then '董事長' else '開發部' end,
               'since', (select max(e.created_at) from public.dev_events e where e.case_id = c.id and e.action not in ('同意機密聲明', '提醒'))) w
        from public.dev_cases c join public.profiles sp on sp.id = c.sales_id left join public.profiles su on su.id = c.supervisor_id
        where c.status in ('待業務確認', '待主管簽核', '待董事長批示', '退回修改')) t), '[]'::jsonb)
  );
end;
$$;

-- 匯出開發案總表（看板的「匯出 Excel」）
create function public.dev_export(p_from date default null, p_to date default null) returns jsonb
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
      '單號', c.case_no, '樣品名稱', c.sample_name, '狀態', c.status, '版次', c.rev,
      '業務', sp.display_name, '主管', su.display_name, '客戶名稱', c.customer, '工程名稱', c.project,
      '預計數量', c.qty, '預計使用（出貨）時間', c.use_date, '圖號', c.drawing_no,
      '建案時間', to_char(c.created_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI'),
      '業務簽名時間', (select to_char(max(s.signed_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_signatures s where s.case_id = c.id and s.rev = c.rev and s.role = 'sales'),
      '主管簽名時間', (select to_char(max(s.signed_at) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') from public.dev_signatures s where s.case_id = c.id and s.rev = c.rev and s.role = 'supervisor'),
      '結案時間', to_char(c.closed_at at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI'),
      '退回／否決／取消原因', (select e.note from public.dev_events e where e.case_id = c.id
                              and e.action in ('退回修改', '主管否決', '業務取消', '開發取消') order by e.id desc limit 1)
    ) order by c.created_at)
    from public.dev_cases c join public.profiles sp on sp.id = c.sales_id left join public.profiles su on su.id = c.supervisor_id
    where c.created_at >= v_from and c.created_at < v_to), '[]'::jsonb);
end;
$$;


-- ---------------------------------------------------------------------
-- 7. 後端（Edge Function）用：LINE 通知、已簽認 PDF 登記
-- ---------------------------------------------------------------------
create function public.claim_dev_notifications(p_limit integer default 20)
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
            and e.action in ('退回修改', '主管否決', '業務取消') order by e.id desc limit 1)
  from claimed c
  join public.profiles p on p.id = c.recipient_id
  join public.dev_cases d on d.id = c.case_id
  join public.profiles s on s.id = d.sales_id
  order by c.id
$$;

create function public.finish_dev_notification(p_id bigint, p_ok boolean, p_error text default null)
returns void language sql security definer set search_path = ''
as $$
  update public.dev_notifications
  set sent_at = case when p_ok then now() else null end,
      error   = case when p_ok then null else left(p_error, 500) end
  where id = p_id
$$;


-- ---------------------------------------------------------------------
-- 8. 權限與資料列安全
-- ---------------------------------------------------------------------
-- 前端不能直接讀寫任何 dev_ 資料表（一律透過上方函式）
revoke all on public.dev_cases, public.dev_revisions, public.dev_signatures, public.dev_events,
              public.dev_acks, public.dev_files, public.dev_notifications, public.dev_counters
  from anon, authenticated;
grant all on public.dev_cases, public.dev_revisions, public.dev_signatures, public.dev_events,
             public.dev_acks, public.dev_files, public.dev_notifications, public.dev_counters
  to service_role;

alter table public.dev_cases         enable row level security;
alter table public.dev_revisions     enable row level security;
alter table public.dev_signatures    enable row level security;
alter table public.dev_events        enable row level security;
alter table public.dev_acks          enable row level security;
alter table public.dev_files         enable row level security;
alter table public.dev_notifications enable row level security;
alter table public.dev_counters      enable row level security;
-- 沒有任何政策：前端一律拒絕；函式以 security definer 執行

-- 簽名、紀錄、機密聲明、圖面版本：連後端也不能修改或刪除
create function public._dev_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '% 只能新增，不能修改或刪除', tg_table_name using errcode = '42501';
end;
$$;
create trigger dev_signatures_append_only before update or delete on public.dev_signatures
  for each row execute function public._dev_append_only();
create trigger dev_events_append_only before update or delete on public.dev_events
  for each row execute function public._dev_append_only();
create trigger dev_acks_append_only before update or delete on public.dev_acks
  for each row execute function public._dev_append_only();
create trigger dev_revisions_append_only before update or delete on public.dev_revisions
  for each row execute function public._dev_append_only();

-- 函式權限：先全部收回，再開放前端需要的
revoke all on function
  public.me_is_dev(), public.me_is_chairman(), public.me_is_dev_manager(),
  public._dev_event(uuid, text, text, uuid), public._dev_notify(uuid, uuid, text),
  public._dev_sign(uuid, text, uuid, text, text, text, text, text, text, text),
  public._dev_lock(uuid, text[]), public._dev_reason(text), public._dev_shown_status(text), public._dev_append_only(),
  public.dev_new_case_id(),
  public.dev_create_case(uuid, uuid, text, text, text, text, date, text, jsonb, text, text, text, integer, text, text, text),
  public.dev_ack(uuid, text),
  public.dev_sales_sign(uuid, smallint, jsonb, uuid, boolean, text, text, text, text),
  public.dev_send_to_supervisor(uuid),
  public.dev_supervisor_sign(uuid, smallint, text, text, boolean, text, text, text, text),
  public.dev_chair_sign(uuid, smallint, text, text, text, text),
  public.dev_return(uuid, text),
  public.dev_revise(uuid, text, text, jsonb, text, text, text, integer, text, text, text),
  public.dev_sales_cancel(uuid, text, text, text, text),
  public.dev_dev_cancel(uuid, text, text, text, text),
  public.dev_remind(uuid),
  public.me_can_view_dev(uuid), public.dev_list(), public.dev_get(uuid), public.dev_my_customers(),
  public.dev_people(), public.dev_todo_count(),
  public.dev_dashboard(date, date), public.dev_export(date, date),
  public.claim_dev_notifications(integer), public.finish_dev_notification(bigint, boolean, text)
from public, anon, authenticated;

grant execute on function
  public.me_is_dev(), public.me_is_chairman(), public.me_is_dev_manager(),
  public.dev_new_case_id(),
  public.dev_create_case(uuid, uuid, text, text, text, text, date, text, jsonb, text, text, text, integer, text, text, text),
  public.dev_ack(uuid, text),
  public.dev_sales_sign(uuid, smallint, jsonb, uuid, boolean, text, text, text, text),
  public.dev_send_to_supervisor(uuid),
  public.dev_supervisor_sign(uuid, smallint, text, text, boolean, text, text, text, text),
  public.dev_chair_sign(uuid, smallint, text, text, text, text),
  public.dev_return(uuid, text),
  public.dev_revise(uuid, text, text, jsonb, text, text, text, integer, text, text, text),
  public.dev_sales_cancel(uuid, text, text, text, text),
  public.dev_dev_cancel(uuid, text, text, text, text),
  public.dev_remind(uuid),
  public.me_can_view_dev(uuid), public.dev_list(), public.dev_get(uuid), public.dev_my_customers(),
  public.dev_people(), public.dev_todo_count(),
  public.dev_dashboard(date, date), public.dev_export(date, date)
to authenticated;

grant execute on function
  public.claim_dev_notifications(integer), public.finish_dev_notification(bigint, boolean, text)
to service_role;
grant execute on all functions in schema public to service_role;
