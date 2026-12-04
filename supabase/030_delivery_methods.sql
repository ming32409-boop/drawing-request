-- 030：文管發放方式改成三種：LINE／紙本或實體／其他
-- 新的發放只能選這三種；以前已經發放的紀錄（Email、雲端連結）照舊保留、不改。
-- 「雲端連結」不再是選項，所以也不再強制貼連結；「連結／備註」維持選填，會一起通知申請人。

alter table public.requests drop constraint if exists requests_delivery_method_check;
alter table public.requests add constraint requests_delivery_method_check
  check (delivery_method in ('LINE', '紙本或實體', '其他', 'Email', '雲端連結'));
comment on constraint requests_delivery_method_check on public.requests is
  '新發放只用 LINE／紙本或實體／其他；Email、雲端連結 為 030 之前的舊紀錄';

create or replace function public.deliver_request(p_request_id uuid, p_method text, p_method_other text default null,
                                                  p_note text default null)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  r      public.requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.me_is_dcc() then
    raise exception '只有文管人員可以發放' using errcode = '42501';
  end if;
  if p_method is null or p_method not in ('LINE', '紙本或實體', '其他') then
    raise exception '請選擇發放方式' using errcode = '22023';
  end if;
  if p_method = '其他' and char_length(btrim(coalesce(p_method_other, ''))) = 0 then
    raise exception '發放方式選「其他」時必須填寫說明' using errcode = '22023';
  end if;
  if char_length(v_note) > 500 then
    raise exception '連結／備註最多 500 字' using errcode = '22023';
  end if;

  select * into r from public.requests where id = p_request_id for update;
  if not found then
    raise exception '找不到這張申請單' using errcode = '22023';
  end if;
  if r.status <> '待文管發放' then
    raise exception '這張申請單目前狀態為「%」，不能發放', r.status using errcode = '22023';
  end if;

  update public.requests set
    status = '已發放結案',
    delivery_method = p_method,
    delivery_method_other = nullif(btrim(coalesce(p_method_other, '')), ''),
    delivery_note = v_note,
    delivered_by = auth.uid(),
    delivered_at = now()
  where id = r.id;
  perform public._log_event(r.id, '發放', 3::smallint, p_method);
  perform public._notify(r.id, r.applicant_id, '已發放');
  return '已發放結案';
end;
$$;

revoke all on function public.deliver_request(uuid, text, text, text) from public, anon;
grant execute on function public.deliver_request(uuid, text, text, text) to authenticated, service_role;
