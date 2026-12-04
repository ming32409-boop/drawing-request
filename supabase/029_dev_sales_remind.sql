-- 029：開發確認——業務也可以提醒主管／董事長
-- 業務簽完名、案子卡在「待主管簽核」或「待董事長批示」時，業務可以用 LINE 再提醒一次。
-- 規則跟開發一樣：同一個開發案 12 小時內只能提醒一次（開發、業務合計），省 LINE 額度。
-- 這個檔可以重複執行。

create or replace function public.dev_remind(p_case uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  r public.dev_cases;
  v_to uuid;
  v_by text;
begin
  r := public._dev_lock(p_case, array['待業務確認', '待主管簽核', '待董事長批示']);
  if public.me_is_dev() then
    v_by := '開發手動提醒';
  elsif r.sales_id = auth.uid() and r.status in ('待主管簽核', '待董事長批示') then
    v_by := '業務手動提醒';
  else
    raise exception '只有開發部或這個案子的業務可以提醒' using errcode = '42501';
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
  perform public._dev_event(p_case, '提醒', v_by);
  return (select display_name from public.profiles where id = v_to);
end;
$$;
