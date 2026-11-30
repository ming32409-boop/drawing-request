-- =====================================================================
-- 013：手機主畫面 App（PWA）用的一次性登入碼
--   主畫面 App 和 LINE 是分開的環境，LINE 的登入跳轉不一定能回到 App。
--   已登入的人在 LINE 裡取得登入碼，再到 App 輸入，就能登入同一個帳號。
--   - 登入碼 8 碼（不含 0/O、1/I/L 等易混字），10 分鐘內有效，只能用一次。
--   - 資料庫只存雜湊，不存原碼；取得新碼時，同一人還沒用的舊碼作廢。
--   - 兌換只有後端（Edge Function line-login）能呼叫；錯誤太多次會暫停兌換。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（012 之後）。
-- =====================================================================

create table public.login_codes (
  code_hash  text primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);
create index login_codes_user_idx on public.login_codes (user_id, created_at);

-- 兌換失敗紀錄（只用來暫停猜碼）
create table public.login_code_failures (
  id bigint generated always as identity primary key,
  at timestamptz not null default now()
);
create index login_code_failures_at_idx on public.login_code_failures (at);

-- 只有資料庫函式能讀寫
alter table public.login_codes enable row level security;
alter table public.login_code_failures enable row level security;
revoke all on public.login_codes from public, anon, authenticated;
revoke all on public.login_code_failures from public, anon, authenticated;

-- 取得登入碼（登入者本人）
create function public.create_login_code()
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  v_bytes bytea;
  v_code text;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  if v_uid is null or not exists (select 1 from public.profiles where id = v_uid) then
    raise exception '請先登入' using errcode = '42501';
  end if;
  if (select count(*) from public.login_codes where user_id = v_uid and created_at > now() - interval '1 hour') >= 10 then
    raise exception '登入碼取得太頻繁，請稍後再試' using errcode = 'P0001';
  end if;

  -- 舊碼作廢、清掉一天前的紀錄
  delete from public.login_codes where user_id = v_uid and used_at is null;
  delete from public.login_codes where expires_at < now() - interval '1 day';
  delete from public.login_code_failures where at < now() - interval '1 day';

  loop
    v_bytes := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
    v_code := '';
    for i in 0..7 loop
      v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 31) + 1, 1);
    end loop;
    begin
      insert into public.login_codes (code_hash, user_id, expires_at)
      values (encode(sha256(convert_to(v_code, 'UTF8')), 'hex'), v_uid, v_expires);
      exit;
    exception when unique_violation then
      -- 極少見：碰到相同的碼，重抽
    end;
  end loop;

  return jsonb_build_object('code', v_code, 'expires_at', v_expires);
end;
$$;

-- 兌換登入碼（只給後端）：成功回傳 user_id 與 line_user_id；碼錯、過期、用過回傳 null
create function public.redeem_login_code(p_code text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'));
  v_uid uuid;
  v_line text;
begin
  if (select count(*) from public.login_code_failures where at > now() - interval '10 minutes') >= 30 then
    return jsonb_build_object('error', 'throttled');
  end if;

  update public.login_codes set used_at = now()
  where code_hash = encode(sha256(convert_to(v_code, 'UTF8')), 'hex')
    and used_at is null and expires_at > now()
  returning user_id into v_uid;

  if v_uid is null then
    insert into public.login_code_failures default values;
    return null;
  end if;

  select line_user_id into v_line from public.profiles where id = v_uid;
  return jsonb_build_object('user_id', v_uid, 'line_user_id', v_line);
end;
$$;

revoke all on function public.create_login_code() from public, anon;
grant execute on function public.create_login_code() to authenticated;
revoke all on function public.redeem_login_code(text) from public, anon, authenticated;
grant execute on function public.redeem_login_code(text) to service_role;
