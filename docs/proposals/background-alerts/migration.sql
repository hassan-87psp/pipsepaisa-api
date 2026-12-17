-- PROPOSAL ONLY. Not applied anywhere. Needs the owner's approval before it runs in production.
-- Price alerts that work while the chart is closed. Uses the existing Gold archive, pg_cron, pg_net and push service.
begin;
create table public.psp_chart_alerts (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 symbol text not null default 'XAUUSD' check (symbol='XAUUSD'),
 kind text not null check (kind in ('cross','above','below')),
 price numeric not null check (price>0 and price<1000000),
 frequency text not null default 'once' check (frequency in ('once','repeat')),
 message text not null default '' check (char_length(message)<=120),
 expires_at timestamptz not null,
 active boolean not null default true,
 created_at timestamptz not null default now(),
 checked_to timestamptz not null default date_trunc('minute',now()),
 fired_at timestamptz, fired_price numeric, fired_count integer not null default 0,
 push_state text not null default 'none' check (push_state in ('none','queued','sent','failed')),
 check (expires_at<=created_at+interval '31 days')
);
create index psp_chart_alerts_active on public.psp_chart_alerts(user_id) where active;
alter table public.psp_chart_alerts enable row level security;
revoke all on public.psp_chart_alerts from public,anon,authenticated;
grant select,delete on public.psp_chart_alerts to authenticated;
-- The result columns can never be written from a browser.
grant insert(id,symbol,kind,price,frequency,message,expires_at),update(kind,price,frequency,message,expires_at,active) on public.psp_chart_alerts to authenticated;
create policy chart_alerts_own on public.psp_chart_alerts for all to authenticated using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));
create policy chart_alerts_session on public.psp_chart_alerts as restrictive for all to authenticated using ((select public.psp_private_chart_access_v1())) with check ((select public.psp_private_chart_access_v1()));
create function psp_chart_security.chart_alert_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 -- One user at a time, so parallel requests cannot pass the limit together.
 perform pg_advisory_xact_lock(hashtextextended('psp_chart_alerts:'||new.user_id::text,0));
 if new.active and (select count(*) from public.psp_chart_alerts a where a.user_id=new.user_id and a.active and a.id<>new.id)>=30 then raise exception 'Alert limit reached'; end if;
 -- A changed or re-enabled alert looks only at candles from now on.
 if tg_op='UPDATE' and (new.kind,new.price) is distinct from (old.kind,old.price) or tg_op='UPDATE' and new.active and not old.active then new.checked_to:=date_trunc('minute',now()); end if;
 return new;
end $$;
revoke all on function psp_chart_security.chart_alert_guard() from public,anon,authenticated;
create trigger chart_alert_guard before insert or update of kind,price,active on public.psp_chart_alerts for each row execute function psp_chart_security.chart_alert_guard();
-- Walks stored one-minute candles that were not checked before; every candle is used once.
create function psp_chart_security.run_chart_alerts() returns integer language plpgsql security definer set search_path='' as $$
declare a record; c record; newest timestamptz; before numeric; hit boolean; fired integer:=0;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('psp_run_chart_alerts',0)) then return 0; end if;
 select max(open_time) into newest from psp_gold_archive.candles where interval_key='1m';
 if newest is null then return 0; end if;
 for a in select * from public.psp_chart_alerts where active and checked_to<=newest order by created_at for update loop
  if a.expires_at<=a.checked_to then update public.psp_chart_alerts set active=false where id=a.id; continue; end if;
  hit:=false;
  select close_price into before from psp_gold_archive.candles where interval_key='1m' and open_time<a.checked_to order by open_time desc limit 1;
  for c in select open_time,high_price h,low_price l,close_price p from psp_gold_archive.candles where interval_key='1m' and open_time>=a.checked_to and open_time<a.expires_at order by open_time limit 3000 loop
   hit:=case a.kind when 'above' then c.h>=a.price when 'below' then c.l<=a.price
    else least(c.l,coalesce(before,c.l))<=a.price and greatest(c.h,coalesce(before,c.h))>=a.price and before is distinct from a.price end;
   before:=c.p;
   if hit then
    update public.psp_chart_alerts set fired_at=c.open_time+interval '1 minute',fired_price=a.price,fired_count=fired_count+1,push_state='queued',active=(a.frequency='repeat'),
     checked_to=case when a.frequency='repeat' then greatest(newest,c.open_time)+interval '1 minute' else c.open_time+interval '1 minute' end where id=a.id;
    fired:=fired+1; exit;
   end if;
  end loop;
  if not hit then update public.psp_chart_alerts set checked_to=newest+interval '1 minute',active=expires_at>newest where id=a.id; end if;
 end loop;
 if fired>0 then
  perform net.http_post(url:='https://etfolhinohgmskbfjoyh.supabase.co/functions/v1/notify-chart-alert',
   headers:=jsonb_build_object('Content-Type','application/json','x-hook-secret',(select decrypted_secret from vault.decrypted_secrets where name='psp_chart_alert_hook_secret' limit 1)),
   body:='{}'::jsonb,timeout_milliseconds:=20000);
 end if;
 return fired;
end $$;
revoke all on function psp_chart_security.run_chart_alerts() from public,anon,authenticated;
-- The archive adds one-minute candles every five minutes, so checking more often would change nothing.
select cron.schedule('psp-chart-alerts-v1','3-58/5 * * * *','select psp_chart_security.run_chart_alerts();');
commit;
