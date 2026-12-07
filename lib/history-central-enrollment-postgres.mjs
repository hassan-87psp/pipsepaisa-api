// Parameterized server-side enrollment. Only creates disabled jobs; never enables or resets a cursor.
export async function enrollSymbolBackfills({query,plan}={}){
 if(typeof query!=='function'||!Array.isArray(plan?.jobs)||plan.jobs.length>5000)throw Error('Trusted reviewed enrollment required');
 const receipts=[];
 for(const j of plan.jobs){
  if(j.enabled!==false||!Number.isSafeInteger(j.seriesId)||j.seriesId<1||!Number.isSafeInteger(j.start)||!Number.isSafeInteger(j.end)||j.end<=j.start||!Number.isSafeInteger(j.verifiedStart)||!Number.isSafeInteger(j.verifiedEnd)||j.verifiedStart>j.start||j.verifiedEnd<j.end||!Number.isInteger(j.pageSlots)||j.pageSlots<1||j.pageSlots>1000||typeof j.rightsEvidence!=='string'||!j.rightsEvidence||typeof j.availabilityEvidence!=='string'||!j.availabilityEvidence)throw Error('Invalid enrollment');
  const result=await query('SELECT psp_history_v2.enroll_backfill($1::bigint,$2::text,$3::timestamptz,$4::timestamptz,$5::integer,$6::text,$7::text,$8::timestamptz,$9::timestamptz) AS result',[j.seriesId,j.revision,new Date(j.start).toISOString(),new Date(j.end).toISOString(),j.pageSlots,j.rightsEvidence,j.availabilityEvidence,new Date(j.verifiedStart).toISOString(),new Date(j.verifiedEnd).toISOString()]);
  if(result?.rows?.length!==1||!result.rows[0].result)throw Error('Enrollment receipt missing');
  receipts.push(result.rows[0].result);
 }
 return receipts;
}
