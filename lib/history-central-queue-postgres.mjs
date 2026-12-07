// Trusted server SQL client only. The candidate migration must be reviewed before activation.
export function createCentralBackfillQueue({query}={}){
 if(typeof query!=='function')throw Error('Trusted SQL query required');
 const iso=t=>{if(!Number.isSafeInteger(t))throw Error('Invalid timestamp');return new Date(t).toISOString();};
 const uuid=t=>{if(typeof t!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)))throw Error('Invalid lease token');return t;};
 const id=n=>{if(!/^[1-9][0-9]{0,18}$/.test(String(n)))throw Error('Invalid identity');return String(n);};
 async function one(sql,args){const r=await query(sql,args);if(r?.rows?.length!==1||!Object.hasOwn(r.rows[0],'result'))throw Error('Invalid SQL receipt');return r.rows[0].result;}
 return Object.freeze({
  claim:({token,now})=>one('SELECT psp_history_v2.claim_backfill($1::timestamptz,$2::uuid) AS result',[iso(now),uuid(token)]),
  phase:({id:jobId,leaseToken,now,phase})=>{
   if(!['validating','ready-for-import','importing'].includes(phase))throw Error('Invalid acquisition phase');
   return one('SELECT psp_history_v2.mark_backfill_phase($1::bigint,$2::uuid,$3::timestamptz,$4::text) AS result',[id(jobId),uuid(leaseToken),iso(now),phase]);
  },
  settle:({id:jobId,leaseToken,now,state,nextStart,gapId,calendarEvidence,expectedOpens,jobId:importId,code,returned})=>{
   if(!['advance','gap','retry','blocked'].includes(state))throw Error('Invalid settlement');
   if(returned!=null&&(!Number.isInteger(returned)||returned<0||returned>1000))throw Error('Invalid checkpoint count');
   return one('SELECT psp_history_v2.settle_backfill($1::bigint,$2::uuid,$3::timestamptz,$4::text,$5::timestamptz,$6::bigint,$7::text,$8::timestamptz[],$9::bigint,$10::text,$11::integer) AS result',[id(jobId),uuid(leaseToken),iso(now),state,nextStart==null?null:iso(nextStart),gapId==null?null:id(gapId),calendarEvidence??null,expectedOpens==null?null:expectedOpens.map(iso),importId==null?null:id(importId),code??null,returned??0]);
  }
 });
}
