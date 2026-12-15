// Offline XAUUSD Dukascopy CSV intake. No database access or source activation.
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createGunzip} from 'node:zlib';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
export const HEADER='timestamp,open,high,low,close,volume';
const FIRST=1052092860000, LAST=1797321300000;
const DEC=/^\d{1,12}(?:\.\d{1,12})?$/;
const exact=s=>{const [a,b='']=s.split('.');return BigInt(a+b.padEnd(12,'0'));};
export function parseDukascopyGoldLine(line,previous=-1,now=Date.now()){
 const f=line.split(',');
 if(f.length!==6||!/^\d{13}$/.test(f[0])||f.slice(1).some(v=>!DEC.test(v)))throw Error('Invalid source row');
 const ms=Number(f[0]);
 if(ms<FIRST||ms%60000||ms<=previous||ms+60000>now)throw Error('Invalid, duplicate or unclosed timestamp');
 const [o,h,l,c]=f.slice(1,5).map(exact);
 if(l<=0n||o<l||c<l||o>h||c>h)throw Error('Invalid OHLC');
 return {ms,open:f[1],high:f[2],low:f[3],close:f[4],volume:f[5]};
}
export async function inspectGoldGzip(path,{expectedSha256,expectedRows,expectedLast,now=Date.now(),batchRows=250000}={}){
 if(!/^[a-f0-9]{64}$/.test(expectedSha256||'')||!Number.isSafeInteger(expectedRows)||expectedRows<1||expectedRows>10000000||!Number.isSafeInteger(expectedLast)||!Number.isInteger(batchRows)||batchRows<1||batchRows>250000)throw Error('Pinned source identity and bounded batch size required');
 let bytes=0,rows=0,first=null,previous=-1,gaps=0,header=false,batch=null;
 const sha=createHash('sha256'),chunks=[];
 const tap=new Transform({transform(data,enc,cb){bytes+=data.length;if(bytes>600000000)return cb(Error('Decoded limit exceeded'));sha.update(data);cb(null,data);}});
 const input=createReadStream(path),gunzip=createGunzip();
 const reader=createInterface({input:tap,crlfDelay:Infinity});
 const done=pipeline(input,gunzip,tap);done.catch(()=>{reader.close();});
 const finish=()=>{if(batch){chunks.push({rows:batch.rows,first:batch.first,last:batch.last,sha256:batch.hash.digest('hex')});batch=null;}};
 try{
  for await(const line of reader){
   if(!header){if(line!==HEADER)throw Error('Invalid source header');header=true;continue;}
   const r=parseDukascopyGoldLine(line,previous,now);
   if(++rows>expectedRows)throw Error('Unexpected extra rows');
   if(first===null)first=r.ms;
   if(previous>=0&&r.ms-previous>60000)gaps++;
   if(!batch)batch={rows:0,first:r.ms,last:r.ms,hash:createHash('sha256')};
   batch.rows++;batch.last=r.ms;batch.hash.update(line+'\n');
   if(batch.rows===batchRows)finish();
   previous=r.ms;
  }
  await done;finish();
  if(!header||rows!==expectedRows||first!==FIRST||previous!==expectedLast||sha.digest('hex')!==expectedSha256)throw Error('Source integrity mismatch');
  return {rows,first,last:previous,bytes,gaps,chunks,source:'dukascopy',instrument:'XAUUSD',basis:'bid',timeframe:'M1',timezone:'UTC',volumeSemantics:'unverified'};
 }finally{reader.close();input.destroy();gunzip.destroy();tap.destroy();await done.catch(()=>{});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [path,expectedSha256]=process.argv.slice(2);
 inspectGoldGzip(path,{expectedSha256,expectedRows:8021808,expectedLast:LAST}).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
