import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {createEvGoldCandidate} from '../lib/ev-gold-private-gateway.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
test('private archive authorization, checksum and bounded pagination with isolated fixture',async()=>{
 const root=await mkdtemp(join(tmpdir(),'psp-ev-private-'));
 try{
 const t=Date.UTC(2025,0,2)/1000,n=2,raw=Buffer.alloc(8+n*40);
 raw.write('PSP1');raw.writeUInt32LE(n,4);
 for(let i=0;i<n;i++){
 raw.writeUInt32LE(t+i*60,8+4*i);
 raw.writeUInt32LE(1,8+4*n+4*i);
 for(let k=0;k<4;k++)raw.writeDoubleLE([100,102,99,101][k],8+8*n+8*n*k+8*i);
 }
 const bytes=gzipSync(raw);await mkdir(join(root,'M1'));await writeFile(join(root,'M1','2025.psp.gz'),bytes);
 const manifest=Buffer.from(JSON.stringify({version:1,symbol:'XAUUSD',calendar:'provisional UTC',price_basis:'bid',files:[{tf:'M1',year:2025,path:'M1/2025.psp.gz',rows:n,first:t,last:t+60,bytes:bytes.length,sha256:sha(bytes)}]}));
 await writeFile(join(root,'manifest.json'),manifest);
 const deps={root,manifestSha256:sha(manifest),clock:()=>Date.UTC(2026,11,8),verifyOwner:async c=>c==='fixture-owner'?'owner':null,authorizeDisplay:async()=>true};
 const q={credential:'fixture-owner',query:{symbol:'XAUUSD',resolution:'1',limit:1}};
 assert.equal((await (await createEvGoldCandidate(deps))(q)).status,503);
 const h=await createEvGoldCandidate({...deps,enabled:true});
 assert.equal((await h({...q,credential:'bad'})).status,403);
 assert.equal((await h({...q,credential:null})).status,401);
 assert.equal((await h({...q,query:{...q.query,limit:1001}})).status,400);
 assert.equal((await h({...q,query:{...q.query,resolution:'unknown'}})).status,400);
 const a=await h(q);assert.equal(a.status,200);assert.equal(a.body.bars.length,1);
 assert.equal(a.body.provider,'ev-trading-labs');assert.equal(a.body.bars[0].time,(t+60)*1000);
 assert.equal(a.body.bars[0].volume,null);assert.equal(a.body.continuityGuaranteed,false);
 const b=await h({...q,query:{...q.query,before:a.body.nextBefore}});assert.equal(b.status,200);assert.equal(b.body.bars[0].time,t*1000);
 let checks=0;const revoke=await createEvGoldCandidate({...deps,enabled:true,authorizeDisplay:async()=>++checks===1});
 assert.equal((await revoke(q)).status,403);
 await assert.rejects(()=>createEvGoldCandidate({...deps,manifestSha256:'0'.repeat(64)}));
 await writeFile(join(root,'M1','2025.psp.gz'),Buffer.from('corrupt'));
 assert.equal((await h(q)).status,503);
 }finally{await rm(root,{recursive:true,force:true});}
});
