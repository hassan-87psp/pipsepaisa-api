// Private PostgreSQL recovery adapter; caller supplies trusted parameterized query.
export function createCentralRecoveryRepository({query,approvedSeries}={}){
 if(typeof query!=='function'||!Array.isArray(approvedSeries)||!approvedSeries.length||approvedSeries.length>500||approvedSeries.some(n=>!Number.isSafeInteger(n)||n<1))throw Error('Explicit recovery scope required');
 const scope=[...new Set(approvedSeries)];
 const iso=t=>{if(!Number.isSafeInteger(t))throw Error('Invalid recovery timestamp');return new Date(t).toISOString().replace('.000Z','Z');};
 const id=n=>{if(!/^[1-9][0-9]{0,18}$/.test(String(n)))throw Error('Invalid recovery identity');return String(n);};
 const uuid=t=>{if(typeof t!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)))throw Error('Invalid lease token');return t;};
 async function one(sql,args){const r=await query(sql,args);if(r?.rows?.length!==1||!Object.hasOwn(r.rows[0],'result'))throw Error('Missing recovery receipt');return r.rows[0].result;}
 return Object.freeze({
  claim:({now,token})=>one('SELECT psp_history_v2.claim_central_recovery($1::timestamptz,$2::uuid,$3::bigint[]) AS result',[iso(now),uuid(token),scope]),
  settle:({id:gapId,leaseToken,now,outcome,code})=>one('SELECT to_jsonb(psp_history_v2.finish_gap($1::bigint,$2::uuid,$3::timestamptz,$4::text,$5::text)) AS result',[id(gapId),uuid(leaseToken),iso(now),outcome,code??null]),
  commit:({id:gapId,leaseToken,now,series,rows})=>{
   if(!scope.includes(series?.id)||!Array.isArray(rows)||rows.length>1000)throw Error('Recovery outside approved scope');
   const canonical=rows.map(r=>({openTime:iso(r.openTime),endTime:iso(r.endTime),open:r.open,high:r.high,low:r.low,close:r.close,volume:r.volume,revision:r.revision})).sort((a,b)=>a.openTime.localeCompare(b.openTime));
   return one('SELECT psp_history_v2.commit_central_recovery($1::bigint,$2::uuid,$3::timestamptz,$4::bigint,$5::jsonb) AS result',[id(gapId),uuid(leaseToken),iso(now),series.id,JSON.stringify(canonical)]);
  }
 });
}
