-- No owner identifier in source. Provision one verified UUID in the private table via trusted administration.
begin;
create schema psp_chart_security;
revoke all on schema psp_chart_security from public,anon,authenticated;
create table psp_chart_security.owner_config (
 singleton boolean primary key default true check(singleton),
 user_id uuid not null references auth.users(id) on delete cascade
);
alter table psp_chart_security.owner_config enable row level security;
revoke all on psp_chart_security.owner_config from public,anon,authenticated;
create function psp_chart_security.is_owner_session() returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(exists(
 select 1 from psp_chart_security.owner_config c
 join auth.users u on u.id=c.user_id
 join auth.sessions s on s.user_id=u.id
 where c.singleton and c.user_id=auth.uid()
 and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
 and (u.banned_until is null or u.banned_until<now())
 and s.id::text=coalesce(auth.jwt()->>'session_id','')
 and (s.not_after is null or s.not_after>now())
 and coalesce(auth.jwt()->>'is_anonymous','true')='false'
 ),false)
$$;
revoke all on function psp_chart_security.is_owner_session() from public,anon,authenticated;
grant usage on schema psp_chart_security to authenticated;
grant execute on function psp_chart_security.is_owner_session() to authenticated;
create function public.psp_private_chart_access_v1() returns boolean
language sql stable security invoker set search_path='' as $$
 select psp_chart_security.is_owner_session()
$$;
revoke all on function public.psp_private_chart_access_v1() from public,anon,authenticated;
grant execute on function public.psp_private_chart_access_v1() to authenticated;
commit;
