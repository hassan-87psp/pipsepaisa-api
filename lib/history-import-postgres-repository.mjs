// Private server/worker adapter. Caller supplies an authorized parameterized SQL client.
// No connections, credentials, API routes or production activation on module import.
export function createPostgresHistoryImportRepository({query}={}){
 if(typeof query!=='function')throw Error('Trusted parameterized database client required');
 const id=n=>{if(!Number.isSafeInteger(n)||n<1)throw Error('Invalid import identity');return n;};
 const integer=(n,min,max)=>{if(!Number.isInteger(n)||n<min||n>max)throw Error('Invalid import range');return n;};
 async function one(sql,params){const result=await query(sql,params);if(!Array.isArray(result?.rows)||result.rows.length>1)throw Error('Invalid import database response');const row=result.rows[0]?.row??null;if(row!==null&&(typeof row!=='object'||Array.isArray(row)))throw Error('Invalid import record');return row;}
 return Object.freeze({
  series:n=>one('SELECT to_jsonb(s) AS row FROM psp_history_v2.series s WHERE id=$1::bigint',[id(n)]),
  job:n=>one('SELECT to_jsonb(j) AS row FROM psp_history_v2.import_jobs j WHERE id=$1::bigint',[id(n)]),
  start:(n,sha,count)=>{if(typeof sha!=='string'||! /^[0-9a-f]{64}$/.test(sha))throw Error('Invalid dataset checksum');return one('SELECT to_jsonb(psp_history_v2.start_import($1::bigint,$2::text,$3::integer)) AS row',[id(n),sha,integer(count,1,600000)]);},
  append:(n,offset,rows)=>{if(!Array.isArray(rows)||rows.length<1||rows.length>1000)throw Error('Invalid import batch');return one('SELECT to_jsonb(psp_history_v2.append_import($1::bigint,$2::integer,$3::jsonb)) AS row',[id(n),integer(offset,0,600000),JSON.stringify(rows)]);},
  finish:n=>one('SELECT to_jsonb(psp_history_v2.finish_import($1::bigint)) AS row',[id(n)]),
  cancel:n=>one('SELECT to_jsonb(psp_history_v2.cancel_import($1::bigint)) AS row',[id(n)])
 });
}
