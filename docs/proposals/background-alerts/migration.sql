-- Development candidate based on the tested proposal. NOT applied to production; requires owner approval.
-- Price alerts that work while the chart is closed. Uses the existing Gold archive, pg_cron, pg_net and push service.
begin;
create table public.psp_chart_alerts (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 symbol text not null default 'XAUUSD' check (symbol='XAUUSD'),
 kind text not null check (kind in ('cross','above','below')),
 price numeric not null check (price>0 and price<1000000),
 name text not null default '' check (char_length(name)<=80),
 frequency text not null default 'once' check (frequency in ('once','repeat')),
 message text not null default '' check (char_length(message)<=120),
 expires_at timestamptz not null,
 active boolean not null default true,
 created_at timestamptz not null default now(),
 checked_to timestamptz not null default date_trunc('minute',now())+interval '1 minute',
 armed_at timestamptz not null default now(),
 condition_met boolean,
 fired_at timestamptz, fired_price numeric, fired_count integer not null default 0,
 check (expires_at>created_at)
);
create index psp_chart_alerts_active on public.psp_chart_alerts(user_id) where active;
alter table public.psp_chart_alerts enable row level security;
revoke all on public.psp_chart_alerts from public,anon,authenticated,service_role;
grant select,delete on public.psp_chart_alerts to authenticated;
-- The result columns can never be written from a browser.
grant insert(id,symbol,kind,price,name,frequency,message,expires_at),update(kind,price,name,frequency,message,expires_at,active) on public.psp_chart_alerts to authenticated;
create policy chart_alerts_own on public.psp_chart_alerts for all to authenticated using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));
create policy chart_alerts_session on public.psp_chart_alerts as restrictive for all to authenticated using ((select psp_chart_security.is_owner_session())) with check ((select psp_chart_security.is_owner_session()));
-- Durable, immutable occurrence snapshots; one event per qualifying completed candle.
-- A deleted rule does not erase its already-triggered history.
create table public.psp_chart_alert_events (
 id uuid primary key default gen_random_uuid(),
 alert_id uuid references public.psp_chart_alerts(id) on delete set null,
 user_id uuid not null references auth.users(id) on delete cascade,
 symbol text not null check(symbol='XAUUSD'),
 kind text not null check(kind in ('cross','above','below')),
 name text not null,
 price numeric not null,
 message text not null,
 candle_time timestamptz not null,
 fired_at timestamptz not null,
 queued_at timestamptz not null default now(),
 push_state text not null default 'queued' check(push_state in ('queued','sent','failed')),
 attempts smallint not null default 0 check(attempts between 0 and 6),
 unique(alert_id,candle_time)
);
create index psp_chart_alert_events_owner on public.psp_chart_alert_events(user_id,fired_at desc);
create index psp_chart_alert_events_queue on public.psp_chart_alert_events(queued_at) where push_state='queued';
alter table public.psp_chart_alert_events enable row level security;
revoke all on public.psp_chart_alert_events from public,anon,authenticated,service_role;
grant select on public.psp_chart_alert_events to authenticated,service_role;
grant update(push_state,attempts) on public.psp_chart_alert_events to service_role;
create policy chart_alert_events_own on public.psp_chart_alert_events for select to authenticated using(user_id=(select auth.uid()) and (select psp_chart_security.is_owner_session()));
create function psp_chart_security.chart_alert_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 -- Serialize rule limits per owner, including concurrent requests.
 perform pg_advisory_xact_lock(hashtextextended('psp_chart_alerts:'||new.user_id::text,0));
 if tg_op='INSERT' and (select count(*) from public.psp_chart_alerts a where a.user_id=new.user_id)>=100 then raise exception 'Alert storage limit reached'; end if;
 if new.active and (select count(*) from public.psp_chart_alerts a where a.user_id=new.user_id and a.active and a.expires_at>now() and a.id<>new.id)>=30 then raise exception 'Alert limit reached'; end if;
 if tg_op='INSERT' or new.expires_at is distinct from old.expires_at or (new.active and not old.active) then
  if new.expires_at<=now() or new.expires_at>now()+interval '31 days' then raise exception 'Expiration must be in the next 31 days'; end if;
 end if;
 -- Ignore the partial creation/rearm minute: archive OHLC cannot establish which side of that minute the touch occurred on.
 if tg_op='UPDATE' and ((new.kind,new.price,new.frequency) is distinct from (old.kind,old.price,old.frequency) or (new.active and not old.active)) then
  new.checked_to:=date_trunc('minute',now())+interval '1 minute';new.armed_at:=now();new.condition_met:=null;
 end if;
 return new;
end $$;
revoke all on function psp_chart_security.chart_alert_guard() from public,anon,authenticated;
create trigger chart_alert_guard before insert or update of kind,price,frequency,active,expires_at on public.psp_chart_alerts for each row execute function psp_chart_security.chart_alert_guard();
-- Retain the existing serialized archive evaluator; process only fully closed, eligible minutes.
-- Repeating above/below alerts rearm after a confirmed close on the other side; crossing uses an observed range or a gap from a prior close.
create function psp_chart_security.run_chart_alerts() returns integer language plpgsql security definer set search_path='' as $$
declare a record; c record; newest timestamptz; before numeric; hit boolean; met boolean; cursor_to timestamptz; fired integer:=0; event_id uuid; hook text; last_event timestamptz;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('psp_run_chart_alerts',0)) then return 0; end if;
 select max(open_time) into newest from psp_gold_archive.candles where interval_key='1m' and open_time+interval '1 minute'<=now();
 -- Expiration is enforced even without new provider history. Allow ten minutes for a normally delayed final eligible candle.
 for a in select * from public.psp_chart_alerts where active and user_id in(select cfg.user_id from psp_chart_security.owner_config cfg join auth.users u on u.id=cfg.user_id where cfg.singleton and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())) and (checked_to<=newest or expires_at+interval '10 minutes'<=now()) order by created_at for update loop
  cursor_to:=a.checked_to;met:=a.condition_met;last_event:=null;
  select close_price into before from psp_gold_archive.candles where interval_key='1m' and open_time<a.checked_to order by open_time desc limit 1;
  for c in select open_time,high_price h,low_price l,close_price p from psp_gold_archive.candles where interval_key='1m' and open_time>=a.checked_to and open_time+interval '1 minute'<=least(a.expires_at,now()) order by open_time limit 3000 loop
   hit:=case a.kind when 'above' then c.h>=a.price and met is distinct from true
    when 'below' then c.l<=a.price and met is distinct from true
    else least(c.l,coalesce(before,c.l))<=a.price and greatest(c.h,coalesce(before,c.h))>=a.price and before is distinct from a.price end;
   before:=c.p;met:=case a.kind when 'above' then c.p>=a.price when 'below' then c.p<=a.price else null end;
   cursor_to:=c.open_time+interval '1 minute';
   if hit then
    event_id:=null;
    insert into public.psp_chart_alert_events(alert_id,user_id,symbol,kind,name,price,message,candle_time,fired_at)
      values(a.id,a.user_id,a.symbol,a.kind,a.name,a.price,a.message,c.open_time,cursor_to)
      on conflict(alert_id,candle_time) do nothing returning id into event_id;
    if event_id is not null then
     update public.psp_chart_alerts set fired_at=cursor_to,fired_price=a.price,fired_count=fired_count+1 where id=a.id;
     fired:=fired+1;last_event:=cursor_to;
    end if;
    if a.frequency='once' then exit; end if;
   end if;
  end loop;
  update public.psp_chart_alerts set checked_to=cursor_to,condition_met=met,
    active=not (a.frequency='once' and last_event is not null) and not ((now()>=a.expires_at and cursor_to+interval '1 minute'>a.expires_at) or a.expires_at+interval '10 minutes'<=now())
    where id=a.id;
 end loop;
 -- Retry queued events on later scheduled runs even when there are no new candles; push service uses occurrence UUIDs.
 update public.psp_chart_alert_events e set push_state='failed' where e.push_state='queued' and (e.queued_at<now()-interval '1 day' or not exists(select 1 from psp_chart_security.owner_config cfg join auth.users u on u.id=cfg.user_id where cfg.singleton and cfg.user_id=e.user_id and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<now())));
 select decrypted_secret into hook from vault.decrypted_secrets where name='psp_chart_alert_hook_secret' limit 1;
 if hook is not null and exists(select 1 from public.psp_chart_alert_events where push_state='queued') then
  perform net.http_post(url:='https://etfolhinohgmskbfjoyh.supabase.co/functions/v1/notify-chart-alert',
   headers:=jsonb_build_object('Content-Type','application/json','x-hook-secret',hook),
   body:='{}'::jsonb,timeout_milliseconds:=45000);
 end if;
 return fired;
end $$;
revoke all on function psp_chart_security.run_chart_alerts() from public,anon,authenticated;
-- The archive adds one-minute candles every five minutes, so checking more often would change nothing.
select cron.schedule('psp-chart-alerts-v1','3-58/5 * * * *','select psp_chart_security.run_chart_alerts();');
commit;
