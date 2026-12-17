// Runs the proposed alert SQL on a throwaway local PostgreSQL, never on the project database. Usage: PGHOST=… PGUSER=… node tests/background-alerts-proposal.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const host=process.env.PGHOST??'';if(!(host.startsWith('/')||['localhost','127.0.0.1'].includes(host)))throw Error('Local PostgreSQL only');
const sql=text=>execFileSync('psql',['-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-d',process.env.PGDATABASE??'postgres'],{input:text,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim(),dir=new URL('../docs/proposals/background-alerts/',import.meta.url),file=n=>readFileSync(new URL(n,dir),'utf8');
const A='00000000-0000-4000-8000-00000000000a',B='00000000-0000-4000-8000-00000000000b',as=(user,text)=>sql(`begin;set local role authenticated;select set_config('test.uid','${user}',true);\n${text};commit;`).split('\n').slice(1).join('\n');
sql(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email_confirmed_at timestamptz default now(),is_anonymous boolean default false,banned_until timestamptz);insert into auth.users(id) values('${A}'),('${B}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;grant usage on schema auth,public to authenticated,anon,service_role;
create schema psp_chart_security;grant usage on schema psp_chart_security to authenticated;create table psp_chart_security.owner_config(singleton boolean,user_id uuid);insert into psp_chart_security.owner_config values(true,'${A}');create function psp_chart_security.is_owner_session() returns boolean language sql stable as $$select current_setting('test.uid',true)='${A}'$$;create function public.psp_private_chart_access_v1() returns boolean language sql stable as $$select current_setting('test.uid',true) in ('${A}','${B}')$$;
create schema psp_gold_archive;create table psp_gold_archive.candles(interval_key text,open_time timestamptz,open_price numeric,high_price numeric,low_price numeric,close_price numeric,primary key(interval_key,open_time));
create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);insert into vault.decrypted_secrets values('psp_chart_alert_hook_secret','fixture');
create schema net;create table net.calls(url text,headers jsonb);create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$insert into net.calls values(url,headers);select 1::bigint$$;
create schema cron;create table cron.job(jobname text,schedule text);create function cron.schedule(a text,b text,c text) returns bigint language sql as $$insert into cron.job values(a,b);select 1::bigint$$;create function cron.unschedule(a text) returns boolean language sql as $$delete from cron.job where jobname=a;select true$$;`);
sql(file('migration.sql'));
const T="date_trunc('minute',now())-interval '1 hour'";
const add=(kind,price,freq='once')=>as(A,`insert into public.psp_chart_alerts(kind,price,name,frequency,expires_at) values('${kind}',${price},'Fixture','${freq}',now()+interval '1 day') returning id`);
const rewind=id=>sql(`alter table public.psp_chart_alerts disable trigger all;update public.psp_chart_alerts set created_at=${T},armed_at=${T},checked_to=${T} where id='${id}';alter table public.psp_chart_alerts enable trigger all;`);
const candle=(minute,o,h,l,c)=>sql(`insert into psp_gold_archive.candles values('1m',${T}+interval '${minute} minutes',${o},${h},${l},${c})`),run=()=>Number(sql('select psp_chart_security.run_chart_alerts()')),state=id=>sql(`select active,fired_count from public.psp_chart_alerts where id='${id}'`);
assert.equal(sql("select schedule from cron.job where jobname='psp-chart-alerts-v1'"),'3-58/5 * * * *');
candle(-3,100,200,50,100);candle(-1,100,101,99,100);
const cross=add('cross',110),above=add('above',120),below=add('below',90),repeat=add('cross',105,'repeat'),repeatAbove=add('above',107,'repeat'),fresh=add('above',1);
for(const id of [cross,above,below,repeat,repeatAbove])rewind(id);
assert.equal(run(),0,'no pre-creation candle');
candle(0,100,104,99,103);assert.equal(run(),0);assert.equal(run(),0);
candle(1,111,112,111,112);assert.equal(run(),3);assert.equal(state(cross),'f|1');assert.equal(state(repeat),'t|1');assert.equal(state(repeatAbove),'t|1');assert.equal(state(fresh),'t|0','creation minute excluded');
candle(2,112,113,104,106);candle(3,106,125,106,124);assert.equal(run(),3,'repeat crossing, new above threshold, and once above');assert.equal(state(repeat),'t|2');assert.equal(state(repeatAbove),'t|2');assert.equal(state(above),'f|1');
assert.equal(run(),0,'no duplicate history on replay');assert.equal(sql('select count(*) from public.psp_chart_alert_events'),'6');assert.equal(sql('select count(distinct id) from public.psp_chart_alert_events'),'6');
assert.equal(sql(`select count(*) from public.psp_chart_alert_events where alert_id='${repeat}'`),'2');
const scheduledCalls=Number(sql('select count(*) from net.calls'));run();assert.equal(Number(sql('select count(*) from net.calls')),scheduledCalls+1,'pending queue retried without new candles');
assert.equal(sql("select min(url)||' '||min(headers->>'x-hook-secret') from net.calls"),'https://etfolhinohgmskbfjoyh.supabase.co/functions/v1/notify-chart-alert fixture');
as(A,`update public.psp_chart_alerts set active=false where id='${repeat}'`);candle(4,124,125,101,102);assert.equal(run(),0);assert.equal(state(repeat),'f|2');
as(A,`update public.psp_chart_alerts set active=true where id='${repeat}'`);candle(5,102,111,101,111);assert.equal(run(),1,'only repeat above rearmed after below close');assert.equal(state(repeat),'t|2','resume skips stale candles');
as(A,`update public.psp_chart_alerts set price=300,name='Changed' where id='${below}'`);assert.equal(run(),0,'editing resets evaluation cursor');
sql(`alter table public.psp_chart_alerts disable trigger all;update public.psp_chart_alerts set created_at=now()-interval '3 days',expires_at=now()-interval '1 day',checked_to=now()-interval '2 days' where id='${repeat}';alter table public.psp_chart_alerts enable trigger all`);assert.equal(run(),0);assert.equal(state(repeat),'f|2','expires without new data');
assert.equal(as(B,'select count(*) from public.psp_chart_alerts'),'0');assert.equal(as(B,'select count(*) from public.psp_chart_alert_events'),'0');
assert.throws(()=>as(B,"insert into public.psp_chart_alerts(kind,price,expires_at) values('cross',1,now()+interval '1 day')"),/row-level security/);
assert.throws(()=>as(A,`update public.psp_chart_alerts set fired_count=9 where id='${above}'`),/permission denied/);
assert.throws(()=>as(A,`insert into public.psp_chart_alerts(user_id,kind,price,expires_at) values('${B}','cross',1,now()+interval '1 day')`),/permission denied/);
assert.throws(()=>as(A,'update public.psp_chart_alert_events set push_state=\'sent\''),/permission denied/);assert.throws(()=>as(A,'select psp_chart_security.run_chart_alerts()'),/permission denied/);
assert.throws(()=>sql('set role anon;select * from public.psp_chart_alerts'),/permission denied/);assert.throws(()=>sql('set role anon;select * from public.psp_chart_alert_events'),/permission denied/);
assert.throws(()=>add('cross',-5),/check constraint/);assert.throws(()=>as(A,"insert into public.psp_chart_alerts(kind,price,expires_at) select 'cross',1000+g,now()+interval '1 day' from generate_series(1,31) g"),/Alert limit reached/);
assert.throws(()=>as(A,"insert into public.psp_chart_alerts(kind,price,expires_at) values('cross',1,now()+interval '32 days')"),/Expiration/);
as(A,`delete from public.psp_chart_alerts where id='${cross}'`);assert.equal(sql("select count(*) from public.psp_chart_alert_events where alert_id is null"),'1','history preserved');
const archived=sql('select count(*) from psp_gold_archive.candles');sql(file('rollback.sql'));assert.equal(sql("select count(*) from cron.job"),'0');assert.equal(sql("select to_regclass('public.psp_chart_alerts') is null and to_regclass('public.psp_chart_alert_events') is null"),'t');assert.equal(sql('select count(*) from psp_gold_archive.candles'),archived);
console.log('PASS database: archive timing, crossing, threshold rearm, pause/edit/expiry, durable deduplication, owner-only RLS, schedule and rollback');
// Controlled OneSignal transport, no network or deployment credentials.
const env={PSP_CHART_ALERT_HOOK_SECRET:'s',SUPABASE_SERVICE_ROLE_KEY:'service',SUPABASE_URL:'https://db.test',ONESIGNAL_REST_API_KEY:'key',ONESIGNAL_APP_ID:'app'};
globalThis.Deno={env:{get:k=>env[k]}};const {handle}=await import(new URL('notify-chart-alert.ts',dir)),calls=[],keys=new Set(),queue=[1,2,3].map(n=>({id:'10000000-0000-4000-8000-00000000000'+n,user_id:A,kind:'cross',price:4100+n,name:'Fixture',message:'Test',attempts:0,push_state:'queued'}));
const send=async(url,o={})=>{assert.ok(String(url).startsWith('https://db.test/')||String(url).startsWith('https://api.onesignal.com/'));const body=o.body?JSON.parse(o.body):null;calls.push([o.method??'GET',String(url),body]);
 if(url.includes('onesignal')){assert.deepEqual(body.include_aliases,{external_id:[A]});assert.equal(body.target_channel,'push');const q=queue.find(x=>x.id===body.idempotency_key);assert.ok(q);if(q===queue[1]&&q.attempts===0){keys.add(q.id);throw Error('response lost');}if(q===queue[2])return Response.json({id:'',errors:['No subscription']});keys.add(q.id);return Response.json({id:'provider-'+q.id,recipients:1});}
 if(o.method==='PATCH'){const q=queue.find(x=>url.includes('id=eq.'+x.id));if(!q||q.push_state!=='queued'||!url.includes('attempts=eq.'+q.attempts))return Response.json([]);Object.assign(q,body);return Response.json([q]);}
 return Response.json(queue.filter(x=>x.push_state==='queued'));
};
const post=secret=>handle(new Request('https://x.test',{method:'POST',headers:{'x-hook-secret':secret}}),send);assert.equal((await post('wrong')).status,403);assert.equal(calls.length,0);
assert.deepEqual(await (await post('s')).json(),{sent:1,failed:1,retry:1,unconfirmed:0});
assert.deepEqual(queue.map(q=>q.push_state),['sent','queued','failed']);
assert.deepEqual(await (await post('s')).json(),{sent:1,failed:0,retry:0,unconfirmed:0});
assert.equal(keys.size,2);assert.equal(calls.filter(c=>c[1].includes('onesignal')&&c[2].idempotency_key===queue[1].id).length,2);
assert.deepEqual(await (await post('s')).json(),{sent:0,failed:0,retry:0,unconfirmed:0});
// Administrator notices: handed out once by the database, recipients never taken from the request.
{const N='00000000-0000-4000-8000-0000000000aa',sentTo=[];let claims=0;const notify=(body,secret='s')=>handle(new Request('https://x.test',{method:'POST',headers:{'x-hook-secret':secret},body:JSON.stringify(body)}),async(url,o)=>{if(String(url).includes('onesignal')){sentTo.push(JSON.parse(o.body));return Response.json({id:'m'});}assert.match(String(url),/rpc\/psp_claim_indicator_request_notice_v1$/);assert.deepEqual(JSON.parse(o.body),{p_notice:N});return Response.json(claims++?null:{title:'P+ Matrix',admins:[A,'bad']});});
assert.equal((await notify({indicator_request:N},'wrong')).status,403);assert.equal((await notify({indicator_request:'x'})).status,400);assert.deepEqual(await (await notify({indicator_request:N,admins:['evil']})).json(),{sent:1});assert.deepEqual(await (await notify({indicator_request:N})).json(),{sent:0});assert.equal(sentTo.length,1);assert.deepEqual([sentTo[0].include_aliases,sentTo[0].idempotency_key,sentTo[0].url],[{external_id:[A]},N,'https://pipsepaisa.com/admin/#indicator-requests']);}
console.log('PASS push: authorized webhook, exact owner alias, unique occurrence keys, safe retry after lost response, no-subscription failure');
