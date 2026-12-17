-- Removes premium indicators, administrator-given chart access and stored member workspaces. Original scripts, all drawings and the earlier
-- chart guests are never touched: drawings of members stay stored but are closed again, exactly as before. Browsers keep their own copy of settings.
begin;
drop policy private_chart_member_session on public.psp_private_chart_drawings;
create policy private_chart_owner_active_session on public.psp_private_chart_drawings as restrictive for all to authenticated
using((select psp_chart_security.is_owner_session())) with check((select psp_chart_security.is_owner_session()));
drop table if exists public.psp_chart_workspaces;
drop function if exists psp_chart_security.chart_workspace_time(),public.psp_claim_indicator_request_notice_v1(uuid),psp_chart_security.claim_indicator_request_notice(uuid);
drop function if exists public.psp_protected_library_v1(),public.psp_protected_indicator_request_v1(uuid),public.psp_protected_indicator_preferences_v1(uuid,jsonb,boolean),public.psp_protected_indicator_source_v1(uuid,integer,text,boolean),public.psp_indicator_admin_v1(text,jsonb);
drop function if exists psp_chart_security.protected_library(),psp_chart_security.protected_request(uuid),psp_chart_security.protected_preferences(uuid,jsonb,boolean),psp_chart_security.protected_indicator_source(uuid,integer,text,boolean),psp_chart_security.indicator_admin(text,jsonb),psp_chart_security.can_use_protected_indicator(uuid),psp_chart_security.is_indicator_admin();
drop table if exists psp_chart_security.protected_indicator_preferences,psp_chart_security.protected_indicator_admin_seen,psp_chart_security.protected_indicator_events,psp_chart_security.protected_indicator_grants,psp_chart_security.protected_indicator_server;
alter table if exists psp_chart_security.protected_indicators drop constraint if exists protected_indicators_current_version;
drop table if exists psp_chart_security.protected_indicator_versions,psp_chart_security.protected_indicators;
-- The guest gate returns to its definition of 17 December 2026.
create or replace function psp_chart_security.is_chart_guest_session() returns boolean
language sql stable security definer set search_path to '' as $$
select exists(select 1 from psp_chart_security.chart_guest_access g join auth.users u on u.id=g.user_id join auth.sessions s on s.user_id=u.id join public.profiles p on p.id=u.id join public.account_verifications v on v.user_id=u.id where g.user_id=auth.uid() and g.expires_at>now() and v.admin_trial_expires_at>now() and p.is_active and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now()) and s.id::text=coalesce(auth.jwt()->>'session_id','') and (s.not_after is null or s.not_after>now()) and coalesce(auth.jwt()->>'is_anonymous','true')='false')
$$;
delete from psp_chart_security.chart_guest_access where admin_managed;
alter table psp_chart_security.chart_guest_access drop column if exists admin_managed;
commit;
