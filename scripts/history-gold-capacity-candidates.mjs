// Offline reviewed capacity upgrade candidate. Does not connect to Supabase or apply SQL.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyManifest} from './history-step03-preflight.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
export const candidate=Object.freeze({rowLimit:10000000,databaseByteLimit:4000000000,minimumDiskBytes:8000000000,stageRows:600000});
const filenames=['history-phase01-import-state.sql','history-phase01-coverage-service.sql','history-phase01-collector-retry.sql'];
export function buildGoldCapacityCandidates({read=path=>readFileSync(resolve(root,path),'utf8')}={}){
 verifyManifest(undefined,read);
 return filenames.map(file=>{
  const original=read('supabase/'+file).toString().replaceAll('\r\n','\n');
  const rowHits=(original.match(/6300000/g)||[]).length,byteHits=(original.match(/2000000000/g)||[]).length;
  const expected={'history-phase01-import-state.sql':[1,2],'history-phase01-coverage-service.sql':[2,1],'history-phase01-collector-retry.sql':[7,1]}[file];
  if(rowHits!==expected[0]||byteHits!==expected[1])throw Error('Unexpected capacity guard inventory: '+file+' '+rowHits+'/'+byteHits);
  let sql=original.replaceAll('6300000',String(candidate.rowLimit)).replaceAll('2000000000',String(candidate.databaseByteLimit));
  if(file.includes('coverage-service'))sql=sql.replace("'tested_isolated_capacity',10000000","'tested_isolated_capacity',6300000");
  if(file.includes('import-state')){
   // Reserve room for a bounded stage write and the final copy while stage rows still exist.
   sql=sql.replace('IF pg_database_size(current_database())>=4000000000 OR','IF pg_database_size(current_database())+n::bigint*1024>=4000000000 OR');
   sql=sql.replace('OR pg_database_size(current_database())>=4000000000 THEN RAISE EXCEPTION', 'OR pg_database_size(current_database())+(SELECT count(*) FROM psp_history_v2.import_stage WHERE job_id=p_job)*512>=4000000000 THEN RAISE EXCEPTION');
   if(!sql.includes('n::bigint*1024')||!sql.includes('WHERE job_id=p_job)*512'))throw Error('Missing projected write capacity guard');
  }
  return {file,sql};
 });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const out=process.argv[2];
 if(!out)throw Error('Explicit new private output directory required');
 const dest=resolve(out);
 const rel=relative(root,dest);if(!rel||(!rel.startsWith('..')&&!isAbsolute(rel)))throw Error('Keep candidate SQL outside repository');
 const files=buildGoldCapacityCandidates();
 mkdirSync(dest,{recursive:false,mode:0o700});
 for(const f of files)writeFileSync(join(dest,f.file),f.sql,{flag:'wx',mode:0o600});
 writeFileSync(join(dest,'REVIEW.json'),JSON.stringify({candidate,activation:false,required:['confirmed provisioned disk and available headroom','isolated production backup restoration','approved source identity and usage rights','full PostgreSQL migration and concurrent writer tests','reviewed migration manifest and deployment']},null,2),{flag:'wx',mode:0o600});
 console.log('Prepared '+files.length+' SQL review candidates; no database changes');
}
