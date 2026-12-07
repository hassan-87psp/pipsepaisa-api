// Read-only audit of the advertised CC-BY-4.0 ta4500/xauusd CSV.
// No assumed timezone, broker identity, price basis, or permission to deploy.
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Transform} from 'node:stream';
export const SOURCE='https://huggingface.co/datasets/ta4500/xauusd';
export function parseHeader(line){
 const cols=line.replace(/^\uFEFF/,'').split(',').map(x=>x.trim().replace(/^"(.*)"$/,'$1').replace(/^<(.*)>$/,'$1').toLowerCase());
 const expected=['datetime','open','high','low','close','tickvol'];
 if(cols.length!==expected.length||new Set(cols).size!==cols.length||expected.some(c=>!cols.includes(c)))throw Error('Unsupported CSV header');
 return expected.map(c=>cols.indexOf(c));
}
export function parseCandidate(line,order){
 if(typeof line!=='string'||line.length>256)throw Error('Invalid CSV row');
 const cells=line.split(',').map(x=>x.trim().replace(/^"(.*)"$/,'$1'));
 if(cells.length!==6)throw Error('Invalid column count');
 const [stamp,...numbers]=order.map(i=>cells[i]);
 if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00$/.test(stamp))throw Error('Invalid wall-clock timestamp');
 // UTC here is a calendar-validation coordinate ONLY; not a claimed source timezone.
 const calendar=stamp.replace(' ','T')+'.000Z',wall=Date.parse(calendar);
 if(!Number.isSafeInteger(wall)||new Date(wall).toISOString()!==calendar)throw Error('Invalid calendar date');
 if(numbers.some(n=>!/^\d+(?:\.\d+)?$/.test(n)))throw Error('Invalid numeric field');
 const [open,high,low,close,tickvol]=numbers.map(Number);
 if(![open,high,low,close].every(v=>Number.isFinite(v)&&v>0)||high<Math.max(open,low,close)||low>Math.min(open,high,close)||!Number.isSafeInteger(tickvol)||tickvol<0)throw Error('Invalid OHLC or tick count');
 return {stamp,wall,open,high,low,close,tickvol};
}
export async function auditRows(lines){
 let order=null,previous=null,first=null,last=null,rows=0,invalid=0,duplicates=0,conflicts=0,outOfOrder=0,observedGapSlots=0;
 for await(const line of lines){
  if(!order){order=parseHeader(line);continue;}
  if(!line.trim())continue;
  rows++;
  let r;try{r=parseCandidate(line,order);}catch{invalid++;continue;}
  if(!first||r.wall<first.wall)first=r;
  if(!last||r.wall>last.wall)last=r;
  if(previous){
   if(r.wall===previous.wall){duplicates++;if(['open','high','low','close','tickvol'].some(k=>r[k]!==previous[k]))conflicts++;}
   else if(r.wall<previous.wall)outOfOrder++;
   else if(r.wall>previous.wall+60000)observedGapSlots+=(r.wall-previous.wall)/60000-1;
  }
  previous=r;
 }
 if(!order||!rows)throw Error('Empty candidate dataset');
 return {source:SOURCE,declaredLicense:'CC-BY-4.0',rows,invalid,adjacentDuplicates:duplicates,adjacentConflicts:conflicts,outOfOrder,observedGapSlots,firstWallClock:first?.stamp??null,lastWallClock:last?.stamp??null,uniqueRows:outOfOrder===0?rows-invalid-duplicates:null,structuralPass:invalid===0&&duplicates===0&&outOfOrder===0,timezoneVerified:false,priceBasisVerified:false,upstreamRightsVerified:false,productionReady:false};
}
export async function auditFile(file){
 const hash=createHash('sha256');const stream=createReadStream(file),tap=new Transform({transform(chunk,enc,cb){hash.update(chunk);cb(null,chunk);}});
 stream.on('error',err=>tap.destroy(err));stream.pipe(tap);
 const lines=createInterface({input:tap,crlfDelay:Infinity});
 try{return {...await auditRows(lines),sha256:hash.digest('hex')};}finally{lines.close();stream.destroy();tap.destroy();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 if(process.argv.length!==3){console.error('Usage: node scripts/audit-hf-gold-candidate.mjs /local/XAUUSD_1m.csv');process.exitCode=1;}
 else auditFile(process.argv[2]).then(r=>{console.log(JSON.stringify(r,null,2));if(!r.structuralPass)process.exitCode=2;}).catch(e=>{console.error('Audit failed: '+e.message);process.exitCode=1;});
}
