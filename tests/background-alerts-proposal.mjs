// Runs the proposed alert SQL on a throwaway local PostgreSQL, never on the project database. Usage: PGHOST=… PGUSER=… node tests/background-alerts-proposal.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const host=process.env.PGHOST??'';if(!(host.startsWith('/')||['localhost','127.0.0.1'].includes(host)))throw Error('Local PostgreSQL only');
const sql=text=>execFileSync('psql',['-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-d',process.env.PGDATABASE??'postgres'],{input:text,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim(),dir=new URL('../docs/proposals/background-alerts/',import.meta.url),file=n=>readFileSync(new URL(n,dir),'utf8');
const A='00000000-0000-4000-8000-00000000000a',B='00000000-0000-4000-8000-00000000000b',as=(user,text)=>sql(`begin;set local role authenticated;select set_config('test.uid','${user}',true);\n${text};commit;`).split('\n').slice(1).join('\n');
sql(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values('${A}'),('${B}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;grant usage on schema auth,public to authenticated,anon;
create schema psp_chart_security;create function public.psp_private_chart_access_v1() returns boolean language sql stable as $$select current_setting('test.uid',true)='${A}'$$;
create schema psp_gold_archive;create table psp_gold_archive.candles(interval_key text,open_time timestamptz,open_price numeric,high_price numeric,low_price numeric,close_price numeric);
create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);insert into vault.decrypted_secrets values('psp_chart_alert_hook_secret','fixture');
create schema net;create table net.calls(url text,headers jsonb);create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$insert into net.calls values(url,headers);select 1::bigint$$;
create schema cron;create table cron.job(jobname text,schedule text);create function cron.schedule(a text,b text,c text) returns bigint language sql as $$insert into cron.job values(a,b);select 1::bigint$$;create function cron.unschedule(a text) returns boolean language sql as $$delete from cron.job where jobname=a;select true$$;`);
sql(file('migration.sql'));
const add=(kind,price,extra='')=>as(A,`insert into public.psp_chart_alerts(kind,price,expires_at${extra?',frequency':''}) values('${kind}',${price},now()+interval '1 day'${extra?`,'${extra}'`:''}) returning id`),candle=(minute,o,h,l,c)=>sql(`insert into psp_gold_archive.candles values('1m',date_trunc('minute',now())+interval '${minute} minutes',${o},${h},${l},${c})`),run=()=>Number(sql('select psp_chart_security.run_chart_alerts()')),state=id=>sql(`select active,fired_count,push_state from public.psp_chart_alerts where id='${id}'`);
// Candles before the alert existed never fire it.
candle(-3,100,200,50,100);candle(-1,100,101,99,100);const cross=add('cross',110),above=add('above',120),below=add('below',90),repeat=add('cross',105,'repeat');assert.equal(run(),0);
candle(1,100,104,99,103);assert.equal(run(),0);assert.equal(run(),0,'the same candle is not read twice');
// 103 → gap to 111: the price was crossed between two candles.
candle(2,111,112,111,112);assert.equal(run(),2);assert.equal(state(cross),'f|1|queued');assert.equal(state(repeat),'t|1|queued');assert.equal(state(above),'t|0|none');
candle(3,112,113,104,106);candle(4,106,125,106,124);assert.equal(run(),2,'the repeating one again, and above 120');assert.equal(state(repeat),'t|2|queued');assert.equal(state(above),'f|1|queued');assert.equal(state(cross),'f|1|queued');
assert.equal(sql('select count(*)||\' \'||min(url)||\' \'||min(headers->>\'x-hook-secret\') from net.calls'),'2 https://etfolhinohgmskbfjoyh.supabase.co/functions/v1/notify-chart-alert fixture');
// Moving an alert starts it fresh; an expired one switches itself off.
as(A,`update public.psp_chart_alerts set price=300 where id='${below}'`);sql(`alter table public.psp_chart_alerts disable trigger all;update public.psp_chart_alerts set created_at=now()-interval '3 days',expires_at=now()-interval '1 day',checked_to=now()-interval '2 days' where id='${repeat}';alter table public.psp_chart_alerts enable trigger all`);candle(5,124,124,123,123);assert.equal(run(),1,'below 300 is true at once');assert.ok(state(repeat).startsWith('f|2'));
// Access: no other user, no session, no forged results, at most 30 active.
assert.equal(as(B,'select count(*) from public.psp_chart_alerts'),'0');assert.throws(()=>as(B,"insert into public.psp_chart_alerts(kind,price,expires_at) values('cross',1,now()+interval '1 day')"),/row-level security/);assert.throws(()=>as(A,`update public.psp_chart_alerts set fired_count=9 where id='${above}'`),/permission denied/);assert.throws(()=>as(A,`insert into public.psp_chart_alerts(user_id,kind,price,expires_at) values('${B}','cross',1,now()+interval '1 day')`),/permission denied/);
assert.throws(()=>as(A,'select psp_chart_security.run_chart_alerts()'),/permission denied/);assert.throws(()=>sql('set role anon;select * from public.psp_chart_alerts'),/permission denied/);assert.throws(()=>add('cross',-5),/check constraint/);
assert.throws(()=>as(A,"insert into public.psp_chart_alerts(kind,price,expires_at) select 'cross',1000+g,now()+interval '1 day' from generate_series(1,31) g"),/Alert limit reached/);
sql(file('rollback.sql'));assert.equal(sql("select count(*) from cron.job"),'0');assert.equal(sql("select to_regclass('public.psp_chart_alerts') is null"),'t');assert.equal(sql('select count(*) from psp_gold_archive.candles'),'7','candles are untouched');
// The push function: wrong secret, then one sent and one failed message.
const env={PSP_CHART_ALERT_HOOK_SECRET:'s',SUPABASE_SERVICE_ROLE_KEY:'service',SUPABASE_URL:'https://db.test',ONESIGNAL_REST_API_KEY:'key',ONESIGNAL_APP_ID:'app'};globalThis.Deno={env:{get:k=>env[k]}};const {handle}=await import(new URL('notify-chart-alert.ts',dir)),calls=[];
const send=async(url,o={})=>{calls.push([o.method??'GET',String(url),o.body?JSON.parse(o.body):null]);if(url.includes('onesignal'))return new Response('{}',{status:calls.filter(c=>c[1].includes('onesignal')).length===1?200:400});return Response.json([{id:'1',user_id:A,kind:'cross',fired_price:4100,message:''},{id:'2',user_id:A,kind:'above',fired_price:4200.5,message:'Sell area'}]);};
const post=secret=>handle(new Request('https://x.test',{method:'POST',headers:{'x-hook-secret':secret}}),send);assert.equal((await post('wrong')).status,403);assert.equal(calls.length,0);assert.deepEqual(await (await post('s')).json(),{sent:1});
assert.deepEqual(calls.filter(c=>c[0]==='PATCH').map(c=>c[2].push_state),['sent','failed']);const push=calls.find(c=>c[1].includes('onesignal'))[2];assert.deepEqual(push.include_aliases,{external_id:[A]});assert.equal(push.headings.en,'XAUUSD crossed 4100.00');
console.log('PASS background alert proposal: evaluation, access rules, limits, push and rollback');
