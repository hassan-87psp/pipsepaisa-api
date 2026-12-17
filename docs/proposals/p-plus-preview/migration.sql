begin;
create table psp_chart_security.preview_products (
 indicator_id uuid primary key references psp_chart_security.protected_indicators(id) on delete cascade,
 enabled boolean not null default false
);
create table psp_chart_security.preview_trials (
 user_id uuid not null references auth.users(id) on delete cascade,
 indicator_id uuid not null references psp_chart_security.preview_products(indicator_id) on delete cascade,
 started_at timestamptz not null,
 primary key (user_id, indicator_id)
);
create table psp_chart_security.preview_pages (
 user_id uuid not null,
 indicator_id uuid not null,
 page_id uuid not null,
 expires_at timestamptz not null,
 primary key (user_id, indicator_id, page_id),
 foreign key (user_id, indicator_id) references psp_chart_security.preview_trials(user_id, indicator_id) on delete cascade
);
alter table psp_chart_security.preview_products enable row level security;
alter table psp_chart_security.preview_trials enable row level security;
alter table psp_chart_security.preview_pages enable row level security;
revoke all on psp_chart_security.preview_products,psp_chart_security.preview_trials,psp_chart_security.preview_pages from public,anon,authenticated;

create function psp_chart_security.preview_allowed(p_indicator uuid) returns boolean language sql stable security definer set search_path to '' as $$
 select coalesce(auth.uid() is not null and public.psp_private_chart_access_v1() and exists(
  select 1 from psp_chart_security.preview_products c join psp_chart_security.protected_indicators i on i.id=c.indicator_id
  where c.indicator_id=p_indicator and c.enabled and i.enabled and i.access_mode='approval'
  and not exists(select 1 from psp_chart_security.protected_indicator_grants g where g.indicator_id=i.id and g.user_id=auth.uid() and g.status in ('rejected','revoked'))),false)
$$;

create function public.psp_premium_preview_offer_v1() returns jsonb language sql stable security definer set search_path to '' as $$
 select coalesce(jsonb_agg(c.indicator_id),'[]'::jsonb) from psp_chart_security.preview_products c
 where c.enabled and psp_chart_security.preview_allowed(c.indicator_id)
$$;

create function public.psp_premium_preview_source_v1(p_indicator uuid,p_revision integer,p_key text,p_page uuid,p_finish boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare uid uuid:=auth.uid(); ts timestamptz:=clock_timestamp(); trial_at timestamptz; until_at timestamptz; payload jsonb;
begin
 if p_page is null or p_finish is null or p_key is null or char_length(p_key) not between 43 and 200
  or not exists(select 1 from psp_chart_security.protected_indicator_server s where s.key_hash=sha256(convert_to(p_key,'UTF8')))
  or not psp_chart_security.preview_allowed(p_indicator)
 then raise exception 'Access denied' using errcode='42501'; end if;
 if p_finish then
  insert into psp_chart_security.preview_trials(user_id,indicator_id,started_at) values(uid,p_indicator,ts) on conflict do nothing;
 end if;
 select started_at into trial_at from psp_chart_security.preview_trials where user_id=uid and indicator_id=p_indicator;
 if trial_at is not null then
  until_at:=trial_at+interval '24 hours';
  if until_at<=ts then
   if p_finish then
    insert into psp_chart_security.preview_pages(user_id,indicator_id,page_id,expires_at) values(uid,p_indicator,p_page,ts+interval '10 seconds') on conflict do nothing;
   end if;
   select expires_at into until_at from psp_chart_security.preview_pages where user_id=uid and indicator_id=p_indicator and page_id=p_page;
   if until_at<=ts then raise exception 'Access denied' using errcode='42501'; end if;
  end if;
 end if;
 if p_finish then
  return jsonb_build_object('id',p_indicator,'expiresAt',until_at,'remainingMs',greatest(0,floor(extract(epoch from (until_at-clock_timestamp()))*1000))::integer);
 end if;
 select jsonb_build_object('id',i.id,'title',i.title,'revision',i.revision,'source',case when i.revision is distinct from p_revision then v.source end)
 into payload from psp_chart_security.protected_indicators i join psp_chart_security.protected_indicator_versions v on v.indicator_id=i.id and v.revision=i.revision where i.id=p_indicator;
 return payload;
end
$$;

revoke all on function psp_chart_security.preview_allowed(uuid),public.psp_premium_preview_offer_v1(),public.psp_premium_preview_source_v1(uuid,integer,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.psp_premium_preview_offer_v1(),public.psp_premium_preview_source_v1(uuid,integer,text,uuid,boolean) to authenticated;
-- Deliberately no enabled product. Verify on a dedicated test indicator before opting P+ in.
commit;
