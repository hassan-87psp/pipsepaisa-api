import test from 'node:test';
import assert from 'node:assert/strict';
import {HISTORICAL_TIMEFRAMES,HISTORICAL_PROVIDER_REGISTRY,validateHistoricalProviderRegistry,assertApprovedHistoricalSource} from '../lib/history-provider-registry.mjs';

const sample=()=>structuredClone(HISTORICAL_PROVIDER_REGISTRY);
const approval={provider:'biquote',instrument:'XAUUSD',sourceSymbol:'XAUUSD',timeframe:'M1',upstreamSource:'verified-upstream',priceBasis:'midpoint',volumeType:'reported-tick-or-actual',sourceTimezone:'UTC',calendarId:'verified-session',rightsEvidence:'written-upstream-grant',availabilityEvidence:'verified-sample'};
const approved=()=>{
 const rows=sample(),r=rows[0];
 Object.assign(r,{upstreamSource:approval.upstreamSource,calendarId:approval.calendarId,rightsStatus:'approved',rightsEvidenceRef:approval.rightsEvidence,availabilityEvidenceRef:approval.availabilityEvidence,activationStatus:'enabled'});
 return rows;
};

test('registry covers all chart resolutions while recording native series separately',()=>{
 assert.equal(HISTORICAL_TIMEFRAMES.length,18);
 assert.equal(validateHistoricalProviderRegistry(sample()).length,HISTORICAL_PROVIDER_REGISTRY.length);
 assert.ok(HISTORICAL_PROVIDER_REGISTRY.every(e=>e.activationStatus==='disabled'));
 assert.ok(HISTORICAL_PROVIDER_REGISTRY.some(e=>e.providerId==='evtradelabs'&&e.instrument==='XAUUSD'));
});
test('unverified rights, unsupported symbol and invalid timeframe never activate',()=>{
 const rows=sample();assert.throws(()=>assertApprovedHistoricalSource(rows,approval),/not approved/);
 const enabled=approved();
 assert.throws(()=>assertApprovedHistoricalSource(enabled,{...approval,instrument:'XAGUSD'}),/not approved/);
 assert.throws(()=>assertApprovedHistoricalSource(enabled,{...approval,timeframe:'M2'}),/not approved/);
 assert.throws(()=>validateHistoricalProviderRegistry([{...enabled[0],nativeTimeframe:'M2'}]),/Invalid/);
 assert.throws(()=>validateHistoricalProviderRegistry([{...enabled[0],nativeTimeframe:'BAD'}]),/Invalid/);
});
test('source, rights, availability and calendar identity must match exact reviewed approval',()=>{
 const rows=approved();assert.equal(assertApprovedHistoricalSource(rows,approval).providerId,'biquote');
 for(const key of ['sourceSymbol','upstreamSource','priceBasis','volumeType','sourceTimezone','calendarId','rightsEvidence','availabilityEvidence']){
  assert.throws(()=>assertApprovedHistoricalSource(rows,{...approval,[key]:'other'}),/not approved/,key);
 }
});
test('duplicate series, malformed availability and unauthorized promotion fail closed',()=>{
 const rows=sample();assert.throws(()=>validateHistoricalProviderRegistry([...rows,structuredClone(rows[0])]),/Duplicate/);
 const future=sample();future[0].observedEarliestDate='2027-01-01T00:00:00Z';assert.throws(()=>validateHistoricalProviderRegistry(future),/range/);
 const unreviewed=sample();unreviewed[0].activationStatus='enabled';assert.throws(()=>validateHistoricalProviderRegistry(unreviewed),/cannot be activated/);
 const revoked=approved();revoked[0].rightsStatus='revoked';assert.throws(()=>validateHistoricalProviderRegistry(revoked),/cannot be activated/);
});
