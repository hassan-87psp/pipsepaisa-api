-- Protected indicators: publication, per-user grants and server-only source access.
-- Proposal only. Apply after the owner approves. Nothing existing is altered; psp_private_pine_scripts is only read.
begin;
create table psp_chart_security.protected_indicators(
 id uuid primary key default gen_random_uuid(),
 script_id uuid not null unique,
 title text not null check(char_length(title) between 1 and 120),
 source text not null check(char_length(source) between 1 and 1000000),
 revision integer not null default 1,
 enabled boolean not null default true,
 published_at timestamptz not null default now());
create table psp_chart_security.protected_indicator_grants(
 indicator_id uuid not null references psp_chart_security.protected_indicators(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 expires_at timestamptz,
 granted_at timestamptz not null default now(),
 primary key(indicator_id,user_id));
-- Only the SHA-256 of the server key is stored. The key itself exists in the server environment alone.
create table psp_chart_security.protected_indicator_server(
 singleton boolean primary key default true check(singleton),
 key_hash bytea not null check(octet_length(key_hash)=32));
alter table psp_chart_security.protected_indicators enable row level security;
alter table psp_chart_security.protected_indicator_grants enable row level security;
alter table psp_chart_security.protected_indicator_server enable row level security;
revoke all on psp_chart_security.protected_indicators,psp_chart_security.protected_indicator_grants,psp_chart_security.protected_indicator_server from public,anon,authenticated;

-- A subscriber needs both: permission to open the chart, and an unexpired grant for this indicator.
create function psp_chart_security.can_use_protected_indicator(p_indicator uuid) returns boolean
language sql stable security definer set search_path to '' as $$
 select coalesce(auth.uid() is not null and exists(select 1 from psp_chart_security.protected_indicators i where i.id=p_indicator and i.enabled and (
  psp_chart_security.is_owner_session() or (public.psp_private_chart_access_v1() and exists(
   select 1 from psp_chart_security.protected_indicator_grants g where g.indicator_id=i.id and g.user_id=auth.uid() and (g.expires_at is null or g.expires_at>now()))))),false) $$;

-- Names only. The source never leaves through this function.
create function psp_chart_security.protected_indicator_list() returns jsonb
language sql stable security definer set search_path to '' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'title',i.title) order by i.title),'[]'::jsonb)
 from psp_chart_security.protected_indicators i where psp_chart_security.can_use_protected_indicator(i.id) $$;

-- Two independent conditions: the caller's own entitled session, and the server key. A subscriber's token alone is refused.
create function psp_chart_security.protected_indicator_source(p_indicator uuid,p_revision integer,p_key text) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare result jsonb;
begin
 if p_key is null or char_length(p_key) not between 43 and 200
  or not exists(select 1 from psp_chart_security.protected_indicator_server s where s.key_hash=sha256(convert_to(p_key,'UTF8')))
  or not psp_chart_security.can_use_protected_indicator(p_indicator) then raise exception 'Access denied' using errcode='42501';end if;
 select jsonb_build_object('id',i.id,'title',i.title,'revision',i.revision,'source',case when i.revision is distinct from p_revision then i.source end)
 into result from psp_chart_security.protected_indicators i where i.id=p_indicator;
 return result;
end $$;

-- Owner management. Publishing copies the saved script, so unfinished edits never reach subscribers.
create function psp_chart_security.protected_indicator_publish(p_script uuid,p_title text) returns uuid
language plpgsql security definer set search_path to '' as $$
declare result uuid;
begin
 if not psp_chart_security.is_owner_session() then raise exception 'Access denied' using errcode='42501';end if;
 insert into psp_chart_security.protected_indicators as t(script_id,title,source)
 select s.id,p_title,s.source from public.psp_private_pine_scripts s where s.id=p_script and s.user_id=auth.uid()
 on conflict(script_id) do update set title=excluded.title,enabled=true,published_at=now(),source=excluded.source,
  revision=t.revision+(t.source is distinct from excluded.source)::integer
 returning t.id into result;
 if result is null then raise exception 'Script not found' using errcode='P0002';end if;
 return result;
end $$;
create function psp_chart_security.protected_indicator_access(p_indicator uuid,p_email text,p_expires timestamptz,p_allowed boolean) returns boolean
language plpgsql security definer set search_path to '' as $$
declare target uuid;
begin
 if not psp_chart_security.is_owner_session() then raise exception 'Access denied' using errcode='42501';end if;
 select u.id into target from auth.users u where lower(u.email)=lower(btrim(p_email)) and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false);
 if target is null then raise exception 'Account not found' using errcode='P0002';end if;
 if p_allowed is true then
  insert into psp_chart_security.protected_indicator_grants(indicator_id,user_id,expires_at) values(p_indicator,target,p_expires)
  on conflict(indicator_id,user_id) do update set expires_at=excluded.expires_at,granted_at=now();
 else delete from psp_chart_security.protected_indicator_grants where indicator_id=p_indicator and user_id=target;end if;
 return p_allowed is true;
end $$;
create function psp_chart_security.protected_indicator_enable(p_indicator uuid,p_enabled boolean) returns boolean
language plpgsql security definer set search_path to '' as $$
begin
 if not psp_chart_security.is_owner_session() then raise exception 'Access denied' using errcode='42501';end if;
 update psp_chart_security.protected_indicators set enabled=p_enabled where id=p_indicator;return found;
end $$;

create function public.psp_protected_indicators_v1() returns jsonb language sql stable set search_path to '' as $$ select psp_chart_security.protected_indicator_list() $$;
create function public.psp_protected_indicator_source_v1(p_indicator uuid,p_revision integer,p_key text) returns jsonb language sql stable set search_path to '' as $$ select psp_chart_security.protected_indicator_source(p_indicator,p_revision,p_key) $$;
create function public.psp_protected_indicator_publish_v1(p_script uuid,p_title text) returns uuid language sql set search_path to '' as $$ select psp_chart_security.protected_indicator_publish(p_script,p_title) $$;
create function public.psp_protected_indicator_access_v1(p_indicator uuid,p_email text,p_expires timestamptz,p_allowed boolean) returns boolean language sql set search_path to '' as $$ select psp_chart_security.protected_indicator_access(p_indicator,p_email,p_expires,p_allowed) $$;
create function public.psp_protected_indicator_enable_v1(p_indicator uuid,p_enabled boolean) returns boolean language sql set search_path to '' as $$ select psp_chart_security.protected_indicator_enable(p_indicator,p_enabled) $$;
do $$ declare f regprocedure; begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='public' and p.proname like 'psp\_protected\_indicator%') or (n.nspname='psp_chart_security' and (p.proname like 'protected\_indicator%' or p.proname='can_use_protected_indicator')) loop
  execute format('revoke all on function %s from public,anon',f);execute format('grant execute on function %s to authenticated',f);
 end loop;
end $$;
commit;
