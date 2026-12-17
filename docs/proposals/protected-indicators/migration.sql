-- Consolidated release migration.
-- Admin-managed premium indicators: publication, versions, access requests, grants, history, chart access and server-only source reading.
-- Members: every account with chart access keeps its own drawings and workspace settings. Administrators: notice of new access requests.
-- Proposal only. Apply after the owner approves. psp_private_pine_scripts is only read.
-- Two existing objects change: the chart guest gate (rows added by an administrator do not need a broker trial) and the session rule
-- of the drawings table (chart access instead of the owner only; the rule that a row belongs to its account stays as it is).
begin;
create table psp_chart_security.protected_indicators(
 id uuid primary key default gen_random_uuid(),
 script_id uuid unique,
 title text not null check(char_length(btrim(title)) between 1 and 120),
 description text not null default '' check(char_length(description)<=1000),
 category text not null default 'Premium' check(char_length(btrim(category)) between 1 and 40),
 -- Two switches give the three modes: open, approval (locked) and disabled. A new indicator is disabled and locked.
 access_mode text not null default 'approval' check(access_mode in ('open','approval')),
 enabled boolean not null default false,
 revision integer not null default 1,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now());
create table psp_chart_security.protected_indicator_versions(
 indicator_id uuid not null references psp_chart_security.protected_indicators(id) on delete cascade,
 revision integer not null check(revision>0),
 label text not null default '' check(char_length(label)<=60),
 source text not null check(octet_length(source) between 1 and 262144),
 created_at timestamptz not null default now(),
 created_by uuid,
 primary key(indicator_id,revision));
alter table psp_chart_security.protected_indicators add constraint protected_indicators_current_version foreign key(id,revision) references psp_chart_security.protected_indicator_versions(indicator_id,revision) deferrable initially deferred;
-- One row per account and indicator, so a request can never exist twice.
create table psp_chart_security.protected_indicator_grants(
 indicator_id uuid not null references psp_chart_security.protected_indicators(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 status text not null check(status in ('pending','approved','rejected','revoked')),
 requested_at timestamptz,
 decided_at timestamptz,
 expires_at timestamptz,
 primary key(indicator_id,user_id));
create index protected_indicator_grants_user on psp_chart_security.protected_indicator_grants(user_id);
create table psp_chart_security.protected_indicator_events(
 id bigint generated always as identity primary key,
 at timestamptz not null default now(),
 action text not null,
 indicator_id uuid,
 user_id uuid,
 actor_id uuid,
 detail jsonb not null default '{}',
 -- One push per request: the number is the delivery key, and the time is set once when a delivery is claimed.
 notice uuid not null default gen_random_uuid(),
 notified_at timestamptz);
create index protected_indicator_events_at on psp_chart_security.protected_indicator_events(at desc);
-- Last request an administrator has seen, for the unread count.
create table psp_chart_security.protected_indicator_admin_seen(
 admin_id uuid primary key references auth.users(id) on delete cascade,
 event_id bigint not null default 0);
create table psp_chart_security.protected_indicator_preferences(
 user_id uuid not null references auth.users(id) on delete cascade,
 indicator_id uuid not null references psp_chart_security.protected_indicators(id) on delete cascade,
 settings jsonb not null default '{}' check(jsonb_typeof(settings)='object' and octet_length(settings::text)<=16384),
 on_chart boolean not null default true,
 updated_at timestamptz not null default now(),
 primary key(user_id,indicator_id));
-- Only the SHA-256 of the server key is stored. The key itself exists in the server environment alone.
create table psp_chart_security.protected_indicator_server(
 singleton boolean primary key default true check(singleton),
 key_hash bytea not null check(octet_length(key_hash)=32));
do $$ declare t text; begin
 foreach t in array array['protected_indicators','protected_indicator_versions','protected_indicator_grants','protected_indicator_events','protected_indicator_admin_seen','protected_indicator_preferences','protected_indicator_server'] loop
  execute format('alter table psp_chart_security.%I enable row level security',t);execute format('revoke all on psp_chart_security.%I from public,anon,authenticated',t);
 end loop;
end $$;

-- Chart access given by an administrator lives in the existing guest table and passes the existing gate.
alter table psp_chart_security.chart_guest_access add column admin_managed boolean not null default false;
create or replace function psp_chart_security.is_chart_guest_session() returns boolean
language sql stable security definer set search_path to '' as $$
select exists(select 1 from psp_chart_security.chart_guest_access g join auth.users u on u.id=g.user_id join auth.sessions s on s.user_id=u.id join public.profiles p on p.id=u.id left join public.account_verifications v on v.user_id=u.id where g.user_id=auth.uid() and g.expires_at>now() and (g.admin_managed or v.admin_trial_expires_at>now()) and p.is_active and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now()) and s.id::text=coalesce(auth.jwt()->>'session_id','') and (s.not_after is null or s.not_after>now()) and coalesce(auth.jwt()->>'is_anonymous','true')='false')
$$;

-- Members keep their own drawings. The existing rule "user_id = auth.uid()" still decides whose rows are visible and writable.
drop policy private_chart_owner_active_session on public.psp_private_chart_drawings;
create policy private_chart_member_session on public.psp_private_chart_drawings as restrictive for all to authenticated
using((select public.psp_private_chart_access_v1())) with check((select public.psp_private_chart_access_v1()));
-- One row of chart settings per account: tool looks, layouts, watchlists and pane grid. No script and no source is stored here.
create table public.psp_chart_workspaces(
 user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
 data jsonb not null check(jsonb_typeof(data)='object' and octet_length(data::text)<=393216),
 updated_at timestamptz not null default now());
alter table public.psp_chart_workspaces enable row level security;
revoke all on public.psp_chart_workspaces from public,anon,authenticated;
grant select,insert(user_id,data),update(user_id,data) on public.psp_chart_workspaces to authenticated;
create policy chart_workspace_own on public.psp_chart_workspaces for all to authenticated using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
create policy chart_workspace_session on public.psp_chart_workspaces as restrictive for all to authenticated
using((select public.psp_private_chart_access_v1())) with check((select public.psp_private_chart_access_v1()));
create function psp_chart_security.chart_workspace_time() returns trigger language plpgsql set search_path to '' as $$ begin new.updated_at:=clock_timestamp();return new;end $$;
revoke all on function psp_chart_security.chart_workspace_time() from public,anon,authenticated;
create trigger chart_workspace_time before insert or update on public.psp_chart_workspaces for each row execute function psp_chart_security.chart_workspace_time();

-- The administrator role of the website, with the same live-session rules as the owner gate.
create function psp_chart_security.is_indicator_admin() returns boolean
language sql stable security definer set search_path to '' as $$
 select coalesce(public.psp_is_admin() and exists(select 1 from auth.users u join auth.sessions s on s.user_id=u.id where u.id=auth.uid()
  and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())
  and s.id::text=coalesce(auth.jwt()->>'session_id','') and (s.not_after is null or s.not_after>now()) and coalesce(auth.jwt()->>'is_anonymous','true')='false'),false) $$;

-- The one entitlement rule. Chart permission is always needed; a locked indicator also needs an approved, unexpired grant.
create function psp_chart_security.can_use_protected_indicator(p_indicator uuid) returns boolean
language sql stable security definer set search_path to '' as $$
 select coalesce(auth.uid() is not null and public.psp_private_chart_access_v1() and exists(select 1 from psp_chart_security.protected_indicators i where i.id=p_indicator and i.enabled and (
  i.access_mode='open' or psp_chart_security.is_owner_session() or exists(
   select 1 from psp_chart_security.protected_indicator_grants g where g.indicator_id=i.id and g.user_id=auth.uid() and g.status='approved' and (g.expires_at is null or g.expires_at>now())))),false) $$;

-- Two independent conditions: the caller's own entitled session, and the server key. A user's token alone is refused.
-- p_manage lets an administrator's server-side check compile an indicator before it is switched on.
create function psp_chart_security.protected_indicator_source(p_indicator uuid,p_revision integer,p_key text,p_manage boolean) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare result jsonb;
begin
 if p_key is null or char_length(p_key) not between 43 and 200
  or not exists(select 1 from psp_chart_security.protected_indicator_server s where s.key_hash=sha256(convert_to(p_key,'UTF8')))
  or not (case when p_manage is true then psp_chart_security.is_indicator_admin() else psp_chart_security.can_use_protected_indicator(p_indicator) end) then raise exception 'Access denied' using errcode='42501';end if;
 select jsonb_build_object('id',i.id,'title',i.title,'revision',i.revision,'source',case when i.revision is distinct from p_revision then v.source end)
 into result from psp_chart_security.protected_indicators i join psp_chart_security.protected_indicator_versions v on v.indicator_id=i.id and v.revision=i.revision where i.id=p_indicator;
 return result;
end $$;

-- What one account sees in the Indicators window. Names and state only; saved settings only while access is valid.
create function psp_chart_security.protected_library() returns jsonb
language sql stable security definer set search_path to '' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'description',x.description,'category',x.category,'state',x.state)
  ||case when x.usable then jsonb_build_object('settings',coalesce(p.settings,'{}'),'on_chart',coalesce(p.on_chart,false)) else '{}' end order by x.title),'[]'::jsonb)
 from (select i.id,i.title,i.description,i.category,psp_chart_security.can_use_protected_indicator(i.id) usable,
   case when i.access_mode='open' then 'open' when psp_chart_security.is_owner_session() then 'approved' when g.status='approved' and g.expires_at<=now() then 'expired' else coalesce(g.status,'locked') end state
  from psp_chart_security.protected_indicators i left join psp_chart_security.protected_indicator_grants g on g.indicator_id=i.id and g.user_id=auth.uid()
  where i.enabled and auth.uid() is not null and public.psp_private_chart_access_v1()) x
 left join psp_chart_security.protected_indicator_preferences p on p.indicator_id=x.id and p.user_id=auth.uid() $$;

-- A request is possible once, and again only after approved access has expired. A refusal is final until an administrator changes it.
create function psp_chart_security.protected_request(p_indicator uuid) returns text
language plpgsql security definer set search_path to '' as $$
declare g psp_chart_security.protected_indicator_grants;event uuid;hook text;
begin
 if auth.uid() is null or not public.psp_private_chart_access_v1() or not exists(select 1 from psp_chart_security.protected_indicators i where i.id=p_indicator and i.enabled and i.access_mode='approval') then raise exception 'Access denied' using errcode='42501';end if;
 insert into psp_chart_security.protected_indicator_grants(indicator_id,user_id,status,requested_at) values(p_indicator,auth.uid(),'pending',now()) on conflict do nothing;
 if not found then
  update psp_chart_security.protected_indicator_grants set status='pending',requested_at=now(),decided_at=null,expires_at=null where indicator_id=p_indicator and user_id=auth.uid() and status='approved' and expires_at<=now();
  if not found then select status into g.status from psp_chart_security.protected_indicator_grants where indicator_id=p_indicator and user_id=auth.uid();return g.status;end if;
 end if;
 insert into psp_chart_security.protected_indicator_events(action,indicator_id,user_id,actor_id) values('requested',p_indicator,auth.uid(),auth.uid()) returning notice into event;
 -- Push through the chart alert function, when it is installed. The request itself never depends on it.
 begin
  select decrypted_secret into hook from vault.decrypted_secrets where name='psp_chart_alert_hook_secret' limit 1;
  if hook is not null then perform net.http_post(url:='https://etfolhinohgmskbfjoyh.supabase.co/functions/v1/notify-chart-alert',headers:=jsonb_build_object('Content-Type','application/json','x-hook-secret',hook),body:=jsonb_build_object('indicator_request',event),timeout_milliseconds:=45000);end if;
 exception when others then raise warning 'Administrator push unavailable';
 end;
 return 'pending';
end $$;

create function psp_chart_security.protected_preferences(p_indicator uuid,p_settings jsonb,p_on_chart boolean) returns boolean
language plpgsql security definer set search_path to '' as $$
begin
 -- Taking an indicator off the chart is always possible; saving anything needs valid access.
 if not psp_chart_security.can_use_protected_indicator(p_indicator) then
  if p_on_chart is not false then raise exception 'Access denied' using errcode='42501';end if;
  update psp_chart_security.protected_indicator_preferences set on_chart=false,updated_at=now() where user_id=auth.uid() and indicator_id=p_indicator;return true;
 end if;
 insert into psp_chart_security.protected_indicator_preferences as t(user_id,indicator_id,settings,on_chart) values(auth.uid(),p_indicator,coalesce(p_settings,'{}'),coalesce(p_on_chart,true))
 on conflict(user_id,indicator_id) do update set settings=coalesce(p_settings,t.settings),on_chart=excluded.on_chart,updated_at=now();
 return true;
end $$;

-- The push function claims a notice once, with the service role. It learns who the administrators are and what was requested, nothing else.
create function psp_chart_security.claim_indicator_request_notice(p_notice uuid) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare result jsonb;
begin
 update psp_chart_security.protected_indicator_events e set notified_at=now() where e.notice=p_notice and e.action='requested' and e.notified_at is null and e.at>now()-interval '1 day'
  and exists(select 1 from psp_chart_security.protected_indicator_grants g where g.indicator_id=e.indicator_id and g.user_id=e.user_id and g.status='pending')
 returning jsonb_build_object('title',(select i.title from psp_chart_security.protected_indicators i where i.id=e.indicator_id),
  'admins',(select coalesce(jsonb_agg(f.id),'[]') from public.profiles f where public.psp_profile_is_admin(f.id) and f.is_active)) into result;
 return result;
end $$;

-- All administration goes through one function with one permission check at the top. It never returns a source.
create function psp_chart_security.indicator_admin(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare me uuid:=auth.uid();i uuid:=nullif(p->>'id','')::uuid;who uuid;rev integer;src text;n integer;until timestamptz:=nullif(p->>'expires','')::timestamptz;detail jsonb:='{}';
begin
 if not psp_chart_security.is_indicator_admin() then raise exception 'Access denied' using errcode='42501';end if;
 if until is not null and until<=now() then raise exception 'The expiry date must be in the future' using errcode='22023';end if;
 if p_action in ('update','version','use_version','mode','decide','grant') and not exists(select 1 from psp_chart_security.protected_indicators where protected_indicators.id=i) then raise exception 'Indicator not found' using errcode='P0002';end if;
 if p_action in ('grant','chart_grant') then
  select u.id into who from auth.users u join public.profiles f on f.id=u.id where lower(u.email)=lower(btrim(p->>'email')) and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and f.is_active;
  if who is null then raise exception 'No active, confirmed account has this email' using errcode='P0002';end if;
 elsif p_action in ('decide','chart_revoke') then who:=(p->>'user')::uuid;end if;

 if p_action='overview' then
  return jsonb_build_object(
   'indicators',(select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'description',x.description,'category',x.category,'mode',case when x.enabled then x.access_mode else 'disabled' end,'locked',x.access_mode='approval','revision',x.revision,'from_script',x.script_id,'updated_at',x.updated_at,
     'versions',(select jsonb_agg(jsonb_build_object('revision',v.revision,'label',v.label,'created_at',v.created_at,'bytes',octet_length(v.source)) order by v.revision desc) from psp_chart_security.protected_indicator_versions v where v.indicator_id=x.id),
     'pending',(select count(*) from psp_chart_security.protected_indicator_grants g where g.indicator_id=x.id and g.status='pending'),
     'approved',(select count(*) from psp_chart_security.protected_indicator_grants g where g.indicator_id=x.id and g.status='approved' and (g.expires_at is null or g.expires_at>now()))) order by x.title),'[]') from psp_chart_security.protected_indicators x),
   'scripts',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'updated_at',s.updated_at,'changed',v.source is distinct from s.source,'indicator',x.id) order by s.updated_at desc),'[]') from public.psp_private_pine_scripts s left join psp_chart_security.protected_indicators x on x.script_id=s.id left join psp_chart_security.protected_indicator_versions v on v.indicator_id=x.id and v.revision=x.revision where s.user_id=me),
   'ready',exists(select 1 from psp_chart_security.protected_indicator_server));
 elsif p_action='members' then
  return (select coalesce(jsonb_agg(jsonb_build_object('indicator',g.indicator_id,'user',g.user_id,'email',u.email,'name',f.full_name,'status',case when g.status='approved' and g.expires_at<=now() then 'expired' else g.status end,'requested_at',g.requested_at,'decided_at',g.decided_at,'expires_at',g.expires_at,'chart',exists(select 1 from psp_chart_security.chart_guest_access c where c.user_id=g.user_id and c.expires_at>now()),
    'unread',g.status='pending' and exists(select 1 from psp_chart_security.protected_indicator_events e where e.action='requested' and e.indicator_id=g.indicator_id and e.user_id=g.user_id and e.id>coalesce((select s.event_id from psp_chart_security.protected_indicator_admin_seen s where s.admin_id=me),0))) order by g.status='pending' desc,coalesce(g.requested_at,g.decided_at) desc),'[]')
   from (select * from psp_chart_security.protected_indicator_grants q where i is null or q.indicator_id=i order by q.status='pending' desc,coalesce(q.requested_at,q.decided_at) desc limit 500) g join auth.users u on u.id=g.user_id left join public.profiles f on f.id=g.user_id);
 elsif p_action='unread' then
  return (select jsonb_build_object('pending',count(*),'unread',count(*) filter(where exists(select 1 from psp_chart_security.protected_indicator_events e where e.action='requested' and e.indicator_id=g.indicator_id and e.user_id=g.user_id and e.id>coalesce((select s.event_id from psp_chart_security.protected_indicator_admin_seen s where s.admin_id=me),0)))) from psp_chart_security.protected_indicator_grants g where g.status='pending');
 elsif p_action='seen' then
  insert into psp_chart_security.protected_indicator_admin_seen(admin_id,event_id) select me,coalesce(max(e.id),0) from psp_chart_security.protected_indicator_events e where e.action='requested'
  on conflict(admin_id) do update set event_id=greatest(excluded.event_id,protected_indicator_admin_seen.event_id);
  return jsonb_build_object('ok',true);
 elsif p_action='chart_members' then
  return (select coalesce(jsonb_agg(jsonb_build_object('user',c.user_id,'email',u.email,'name',f.full_name,'granted_at',c.granted_at,'expires_at',nullif(c.expires_at,'infinity'),'expired',c.expires_at<=now(),'managed',c.admin_managed) order by c.granted_at desc),'[]') from psp_chart_security.chart_guest_access c join auth.users u on u.id=c.user_id left join public.profiles f on f.id=c.user_id);
 elsif p_action='history' then
  return (select coalesce(jsonb_agg(jsonb_build_object('at',e.at,'action',e.action,'title',x.title,'email',u.email,'actor',a.email,'detail',e.detail) order by e.id desc),'[]') from (select * from psp_chart_security.protected_indicator_events q where i is null or q.indicator_id=i order by q.id desc limit 300) e left join psp_chart_security.protected_indicators x on x.id=e.indicator_id left join auth.users u on u.id=e.user_id left join auth.users a on a.id=e.actor_id);

 elsif p_action in ('publish','create','version') then
  if p_action='create' or p_action='version' and nullif(p->>'source','') is not null then src:=p->>'source';
  else
   select s.source into src from public.psp_private_pine_scripts s where s.user_id=me and s.id=case when p_action='publish' then (p->>'script')::uuid else (select x.script_id from psp_chart_security.protected_indicators x where x.id=i) end;
   if src is null then raise exception 'Script not found' using errcode='P0002';end if;
  end if;
  if src is null or src !~ '(^|\n)\s*(indicator|study|strategy)\s*\(' then raise exception 'This is not a Pine indicator' using errcode='22023';end if;
  if p_action='version' then
   perform 1 from psp_chart_security.protected_indicators x where x.id=i for update;
   if exists(select 1 from psp_chart_security.protected_indicators x join psp_chart_security.protected_indicator_versions v on v.indicator_id=x.id and v.revision=x.revision where x.id=i and v.source=src) then raise exception 'This version is already in use' using errcode='22023';end if;
   select max(v.revision)+1 into rev from psp_chart_security.protected_indicator_versions v where v.indicator_id=i;
  else
   if p_action='publish' and exists(select 1 from psp_chart_security.protected_indicators x where x.script_id=(p->>'script')::uuid) then raise exception 'This script is already published. Add a new version instead' using errcode='22023';end if;
   i:=gen_random_uuid();rev:=1;insert into psp_chart_security.protected_indicators(id,script_id,title,description,category) values(i,case when p_action='publish' then (p->>'script')::uuid end,btrim(p->>'title'),coalesce(p->>'description',''),coalesce(nullif(btrim(p->>'category'),''),'Premium'));
  end if;
  insert into psp_chart_security.protected_indicator_versions(indicator_id,revision,label,source,created_by) values(i,rev,coalesce(p->>'label',''),src,me);
  update psp_chart_security.protected_indicators x set revision=rev,updated_at=now() where x.id=i;detail:=jsonb_build_object('revision',rev);
 elsif p_action='update' then
  update psp_chart_security.protected_indicators x set title=btrim(coalesce(p->>'title',x.title)),description=coalesce(p->>'description',x.description),category=btrim(coalesce(p->>'category',x.category)),updated_at=now() where x.id=i;
 elsif p_action='use_version' then
  rev:=(p->>'revision')::integer;if not exists(select 1 from psp_chart_security.protected_indicator_versions v where v.indicator_id=i and v.revision=rev) then raise exception 'Version not found' using errcode='P0002';end if;
  update psp_chart_security.protected_indicators x set revision=rev,updated_at=now() where x.id=i;detail:=jsonb_build_object('revision',rev);
 elsif p_action='mode' then
  -- Disabling keeps the lock, so switching on again restores the earlier mode.
  if p->>'mode' not in ('open','approval','disabled','enabled') or p->>'mode' is null then raise exception 'Invalid access mode' using errcode='22023';end if;
  update psp_chart_security.protected_indicators x set enabled=p->>'mode'<>'disabled',access_mode=case when p->>'mode' in ('open','approval') then p->>'mode' else x.access_mode end,updated_at=now() where x.id=i;detail:=jsonb_build_object('mode',p->>'mode');
 elsif p_action='grant' then
  insert into psp_chart_security.protected_indicator_grants(indicator_id,user_id,status,decided_at,expires_at) values(i,who,'approved',now(),until) on conflict(indicator_id,user_id) do update set status='approved',decided_at=now(),expires_at=until;detail:=jsonb_build_object('expires',until);
 elsif p_action='decide' then
  if p->>'decision' not in ('approved','rejected','revoked') or p->>'decision' is null then raise exception 'Invalid decision' using errcode='22023';end if;
  update psp_chart_security.protected_indicator_grants g set status=p->>'decision',decided_at=now(),expires_at=case when p->>'decision'='approved' then until else null end
  where g.indicator_id=i and g.user_id=who and (p->>'decision'='approved' or p->>'decision'='rejected' and g.status='pending' or p->>'decision'='revoked' and g.status='approved');
  if not found then raise exception 'This request was already decided' using errcode='P0002';end if;
  if p->>'decision'='revoked' then update psp_chart_security.protected_indicator_preferences q set on_chart=false where q.user_id=who and q.indicator_id=i;end if;
  p_action:=p->>'decision';detail:=jsonb_build_object('expires',until);
 elsif p_action='chart_grant' then
  insert into psp_chart_security.chart_guest_access(user_id,expires_at,granted_at,admin_managed) values(who,coalesce(until,'infinity'),now(),true) on conflict(user_id) do update set expires_at=excluded.expires_at,granted_at=now(),admin_managed=true;detail:=jsonb_build_object('expires',until);
 elsif p_action='chart_revoke' then
  delete from psp_chart_security.chart_guest_access c where c.user_id=who;if not found then raise exception 'This account has no chart access' using errcode='P0002';end if;
 else raise exception 'Unknown action' using errcode='22023';end if;
 insert into psp_chart_security.protected_indicator_events(action,indicator_id,user_id,actor_id,detail) values(p_action,i,who,me,detail);
 return jsonb_build_object('ok',true,'id',i);
end $$;

create function public.psp_protected_library_v1() returns jsonb language sql stable set search_path to '' as $$ select psp_chart_security.protected_library() $$;
create function public.psp_protected_indicator_request_v1(p_indicator uuid) returns text language sql set search_path to '' as $$ select psp_chart_security.protected_request(p_indicator) $$;
create function public.psp_protected_indicator_preferences_v1(p_indicator uuid,p_settings jsonb,p_on_chart boolean) returns boolean language sql set search_path to '' as $$ select psp_chart_security.protected_preferences(p_indicator,p_settings,p_on_chart) $$;
create function public.psp_protected_indicator_source_v1(p_indicator uuid,p_revision integer,p_key text,p_manage boolean default false) returns jsonb language sql stable set search_path to '' as $$ select psp_chart_security.protected_indicator_source(p_indicator,p_revision,p_key,p_manage) $$;
create function public.psp_indicator_admin_v1(p_action text,p jsonb default '{}') returns jsonb language sql set search_path to '' as $$ select psp_chart_security.indicator_admin(p_action,p) $$;
create function public.psp_claim_indicator_request_notice_v1(p_notice uuid) returns jsonb language sql security definer set search_path to '' as $$ select psp_chart_security.claim_indicator_request_notice(p_notice) $$;
revoke all on function psp_chart_security.claim_indicator_request_notice(uuid),public.psp_claim_indicator_request_notice_v1(uuid) from public,anon,authenticated;
grant execute on function public.psp_claim_indicator_request_notice_v1(uuid) to service_role;
do $$ declare f regprocedure; begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='public' and p.proname in ('psp_protected_library_v1','psp_protected_indicator_request_v1','psp_protected_indicator_preferences_v1','psp_protected_indicator_source_v1','psp_indicator_admin_v1'))
   or (n.nspname='psp_chart_security' and p.proname in ('protected_library','protected_request','protected_preferences','protected_indicator_source','indicator_admin','is_indicator_admin','can_use_protected_indicator')) loop
  execute format('revoke all on function %s from public,anon',f);execute format('grant execute on function %s to authenticated',f);
 end loop;
end $$;
commit;
