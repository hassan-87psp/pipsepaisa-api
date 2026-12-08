import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAvailabilityInventory} from '../scripts/history-step05-catalogue.mjs';
const capturedAt='2026-12-08T00:00:00Z';
test('catalogue preserves every provider symbol and all 18 timeframes without inventing coverage',()=>{
 const r=buildAvailabilityInventory([{name:'US30',type:'index'},{name:'XAUUSD',type:'metal'},{name:'USDZAR',type:'forex'},{name:'ETHUSD',type:'crypto'}],{capturedAt});
 assert.equal(r.count,4);assert.equal(r.instruments[0].symbol,'XAUUSD');assert.equal(r.centralImportAuthorized,false);
 assert.ok(r.instruments.every(x=>x.providerSymbol===x.symbol&&x.timeframes.length===18));
 assert.ok(r.instruments.find(x=>x.symbol==='USDZAR').timeframes.every(t=>t.state==='under-verification'));
 assert.equal(r.instruments[0].timeframes.find(x=>x.timeframe==='M1').state,'permission-blocked');
});
test('rejects duplicate and invalid symbols',()=>{
 for(const rows of [[{name:'XAUUSD'},{name:'XAUUSD'}],[{name:'../x'}],[]])assert.throws(()=>buildAvailabilityInventory(rows,{capturedAt}));
});
