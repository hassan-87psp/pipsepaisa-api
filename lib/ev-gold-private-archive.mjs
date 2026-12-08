// Private archive candidate. No production endpoint registration.
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const frames=new Set('M1 M2 M3 M5 M10 M15 M30 M45 H1 H2 H3 H4 H6 H8 H12 D1 W1 MN1'.split(' '));
export async function openArchive(root){
 const manifest=JSON.parse(await readFile(resolve(root,'manifest.json'),'utf8'));
 if(manifest.version!==1||manifest.symbol!=='XAUUSD')throw Error('Invalid archive manifest');
 async function decode(f){
  if(!frames.has(f.tf)||!Number.isInteger(f.year)||f.year<2003||f.year>2026||f.path!==`${f.tf}/${f.year}.psp.gz`||!Number.isInteger(f.rows)||f.rows<1||f.rows>600000)throw Error('Invalid archive entry');
  const bytes=await readFile(resolve(root,f.path));if(bytes.length!==f.bytes||createHash('sha256').update(bytes).digest('hex')!==f.sha256)throw Error('Archive checksum mismatch');
  const raw=gunzipSync(bytes,{maxOutputLength:8+600000*40});const n=raw.readUInt32LE(4);
  if(raw.toString('ascii',0,4)!=='PSP1'||n!==f.rows||raw.length!==8+n*40)throw Error('Invalid archive payload');
  const timestamp=i=>raw.readUInt32LE(8+4*i);
  if(timestamp(0)!==f.first||timestamp(n-1)!==f.last)throw Error('Archive boundary mismatch');
  const candle=i=>({time:timestamp(i),open:raw.readDoubleLE(8+8*n+8*i),high:raw.readDoubleLE(8+16*n+8*i),low:raw.readDoubleLE(8+24*n+8*i),close:raw.readDoubleLE(8+32*n+8*i),observations:raw.readUInt32LE(8+4*n+4*i)});
  function lower(x){let lo=0,hi=n;while(lo<hi){let m=(lo+hi)>>>1;if(timestamp(m)<x)lo=m+1;else hi=m;}return lo;}
  return {n,timestamp,candle,lower};
 }
 async function page({timeframe,before,from=0,limit=1000}){
  if(!frames.has(timeframe)||!Number.isSafeInteger(before)||!Number.isSafeInteger(from)||from>=before||!Number.isInteger(limit)||limit<1||limit>1000)throw Error('Invalid query');
  const files=manifest.files.filter(f=>f.tf===timeframe&&f.first<before&&f.last>=from).sort((a,b)=>b.year-a.year);const result=[];let remaining=limit;
  for(const f of files){if(!remaining)break;const d=await decode(f);const end=d.lower(before),start=Math.max(d.lower(from),end-remaining);for(let i=end-1;i>=start;i--)result.push(d.candle(i));remaining=limit-result.length;}
  result.reverse();return {candles:result,nextBefore:result.length?result[0].time:null,calendar:manifest.calendar,priceBasis:manifest.price_basis};
 }
 return {manifest,decode,page};
}
