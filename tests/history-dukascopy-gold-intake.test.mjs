import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDukascopyGoldLine,inspectGoldGzip,HEADER} from '../lib/history-dukascopy-gold-intake.mjs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const first=1052092860000,now=Date.UTC(2026,11,16);
const line=(t=first)=>t+',340.345,340.707,340.215,340.452,0.01184';
test('exact decimal strings and original epoch milliseconds',()=>{
 const row=parseDukascopyGoldLine(line(),-1,now);
 assert.equal(row.ms,first);assert.equal(row.volume,'0.01184');assert.equal(row.open,'340.345');
});
test('rejects rounded timestamp, duplicate, invalid OHLC, negative volume and future',()=>{
 for(const [s,prev,clock] of [[line().replace(String(first),'1.05209E+12'),-1,now],[line(),first,now],[line().replace('340.707','340.1'),-1,now],[line().replace('0.01184','-1'),-1,now],[line(),-1,first]])assert.throws(()=>parseDukascopyGoldLine(s,prev,clock));
});
test('gzip checksum and deterministic chunk boundaries',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'gold-fixture-'));
 try{
 const p=join(dir,'test.csv.gz'),raw=HEADER+'\n'+line()+'\n'+line(first+60000)+'\n'+line(first+180000)+'\n';
 await writeFile(p,gzipSync(raw));
 const opts={expectedSha256:createHash('sha256').update(raw).digest('hex'),expectedRows:3,expectedLast:first+180000,now,batchRows:2};
 const r=await inspectGoldGzip(p,opts);
 assert.equal(r.rows,3);assert.equal(r.gaps,1);assert.deepEqual(r.chunks.map(c=>c.rows),[2,1]);
 assert.deepEqual(r,await inspectGoldGzip(p,opts));
 await assert.rejects(inspectGoldGzip(p,{...opts,expectedSha256:'0'.repeat(64)}),/integrity/);
 await assert.rejects(inspectGoldGzip(p,{...opts,expectedRows:2}),/extra/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
