// Server-only historical source registry. A catalog listing is not a collection grant.
// Approval requires a code review with exact upstream, calendar and rights evidence.
export const HISTORICAL_TIMEFRAMES=Object.freeze(['M1','M2','M3','M5','M10','M15','M30','M45','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1']);
const native=new Set(['M1','M5','M15','M30','H1','H4','D1','H12']);
const unknown='unverified';
const sampleEvidence='docs/history-step01-provider-decision.md#xauusd-observed-sample';
const candidate=(providerId,instrument,sourceSymbol,nativeTimeframe,availabilityEvidenceRef,extra={})=>({
 providerId,instrument,sourceSymbol,nativeTimeframe,
 claimedEarliestDate:null,observedEarliestDate:null,observedLatestDate:null,observedRows:null,
 upstreamSource:unknown,priceBasis:unknown,volumeType:unknown,sourceTimezone:unknown,calendarId:unknown,
 rightsStatus:'unverified',rightsEvidenceRef:null,availabilityEvidenceRef,
 verifiedAt:'2026-12-07',activationStatus:'disabled',
 collectionLimits:{maxBarsPerRequest:null,requestsPerMinute:null,bulkDownload:'unverified',authentication:'unverified',updateFrequency:'unverified'},
 ...extra
});

// Observed dates below are the bounded response to a 2026-12-07 probe, not full-history claims.
const biquoteSamples=[
 ['M1','2026-12-07T10:00:00Z','2026-12-07T14:59:00Z',300],
 ['M5','2026-12-04T13:55:00Z','2026-12-07T14:55:00Z',288],
 ['M15','2026-12-03T12:45:00Z','2026-12-07T14:45:00Z',192],
 ['M30','2026-12-01T10:30:00Z','2026-12-07T14:30:00Z',192],
 ['H1','2026-11-26T03:00:00Z','2026-12-07T14:00:00Z',168],
 ['H4','2026-10-27T04:00:00Z','2026-12-07T08:00:00Z',180],
 ['D1','2025-04-29T00:00:00Z','2026-12-06T00:00:00Z',499]
];
export const HISTORICAL_PROVIDER_REGISTRY=Object.freeze([
 ...biquoteSamples.map(([nativeTimeframe,observedEarliestDate,observedLatestDate,observedRows])=>candidate(
  'biquote','XAUUSD','XAUUSD',nativeTimeframe,sampleEvidence,{
   observedEarliestDate,observedLatestDate,observedRows,priceBasis:'midpoint',sourceTimezone:'UTC',
   volumeType:'reported-tick-or-actual',rightsEvidenceRef:'https://api.biquote.io/terms.html',
   rightsStatus:'conditional-upstream',
   collectionLimits:{maxBarsPerRequest:1000,requestsPerMinute:15000,bulkDownload:'no',authentication:'none',updateFrequency:'rolling-live'}
  }
 )),
 candidate('evtradelabs','XAUUSD','XAUUSD','M5',sampleEvidence,{
  claimedEarliestDate:'2003-01-01',observedRows:142099,upstreamSource:'Dukascopy-derived; exact rights unverified',
  priceBasis:'bid-and-ask',sourceTimezone:'UTC',volumeType:unknown,
  collectionLimits:{maxBarsPerRequest:null,requestsPerMinute:null,bulkDownload:'annual-gzip',authentication:'none for closed-year M5+',updateFrequency:'annual and current-year account'}
 }),
 candidate('histdata','XAUUSD','XAU/USD','M1','https://www.histdata.com/f-a-q/',{
  priceBasis:'bid',sourceTimezone:'fixed-EST-UTC-5',
  collectionLimits:{maxBarsPerRequest:null,requestsPerMinute:null,bulkDownload:'FTP/SFTP terms unverified',authentication:'unverified',updateFrequency:'unverified'}
 }),
 candidate('algospecial','XAUUSD','XAUUSD','M1','https://www.algospecial.com/data-api/',{
  claimedEarliestDate:'2024-10-21',
  collectionLimits:{maxBarsPerRequest:2000,requestsPerMinute:60,bulkDownload:'paid-full-history',authentication:'none for preview',updateFrequency:'unverified'}
 }),
 candidate('dukascopy','XAUUSD','XAUUSD','M1','docs/history-gold-2003-intake.md',{
  observedEarliestDate:'2003-05-05T00:01:00Z',observedLatestDate:'2026-12-15T07:55:00Z',observedRows:8021808,
  upstreamSource:'Dukascopy (owner-supplied bid CSV)',priceBasis:'bid',sourceTimezone:'UTC',verifiedAt:'2026-12-15',
  rightsEvidenceRef:'https://www.dukascopy.com/swiss/english/legal-pages/terms-of-use/'
 }),
 candidate('binance','BTCUSDT','BTCUSDT','M1','https://github.com/binance/binance-public-data/blob/master/README.md',{
  upstreamSource:'Binance spot',priceBasis:'exchange-trades',sourceTimezone:'UTC',volumeType:'base-asset'
 }),
 candidate('kraken','BTCUSD','XBTUSD','M1','https://support.kraken.com/articles/360047124832-downloadable-historical-ohlcvt-open-high-low-close-volume-trades-data',{
  upstreamSource:'Kraken spot',priceBasis:'exchange-trades',sourceTimezone:'UTC',volumeType:'base-asset'
 })
 ].map(e=>Object.freeze({...e,collectionLimits:Object.freeze(e.collectionLimits)})));

const text=(v,max=512)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max;
const symbol=v=>text(v,32)&&/^[A-Z0-9._/-]+$/.test(v);
const date=v=>v===null||typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===new Date(Date.parse(v)).toISOString();
export function validateHistoricalProviderRegistry(entries){
 if(!Array.isArray(entries)||entries.length<1||entries.length>5000)throw Error('Historical registry required');
 const keys=new Set();
 for(const e of entries){
  if(!e||!text(e.providerId,80)||!/^[a-z][a-z0-9-]{0,79}$/.test(e.providerId)||!symbol(e.instrument)||!symbol(e.sourceSymbol)||!native.has(e.nativeTimeframe)||
   !text(e.availabilityEvidenceRef,1000)||!text(e.verifiedAt,10)||!/^\d{4}-\d{2}-\d{2}$/.test(e.verifiedAt)||!Number.isFinite(Date.parse(e.verifiedAt))||
   !['unverified','conditional-upstream','approved','revoked'].includes(e.rightsStatus)||
   !['disabled','enabled'].includes(e.activationStatus)||
   ![e.upstreamSource,e.priceBasis,e.volumeType,e.sourceTimezone,e.calendarId].every(v=>text(v,240))||
   ![e.claimedEarliestDate,e.observedEarliestDate,e.observedLatestDate].every(date)||
   e.observedRows!==null&&(!Number.isSafeInteger(e.observedRows)||e.observedRows<0)||
   e.rightsEvidenceRef!==null&&!text(e.rightsEvidenceRef,1000)||
   !e.collectionLimits||e.collectionLimits.maxBarsPerRequest!==null&&(!Number.isInteger(e.collectionLimits.maxBarsPerRequest)||e.collectionLimits.maxBarsPerRequest<1)||
   e.collectionLimits.requestsPerMinute!==null&&(!Number.isInteger(e.collectionLimits.requestsPerMinute)||e.collectionLimits.requestsPerMinute<1)||
   !['bulkDownload','authentication','updateFrequency'].every(k=>text(e.collectionLimits[k],120)))throw Error('Invalid historical provider registry entry');
  const key=JSON.stringify([e.providerId,e.instrument,e.nativeTimeframe]);
  if(keys.has(key))throw Error('Duplicate historical provider series');keys.add(key);
  if(e.observedEarliestDate&&e.observedLatestDate&&Date.parse(e.observedEarliestDate)>Date.parse(e.observedLatestDate))throw Error('Invalid observed availability range');
  if(e.activationStatus==='enabled'&&(
   e.rightsStatus!=='approved'||!text(e.rightsEvidenceRef,1000)||
   [e.upstreamSource,e.priceBasis,e.volumeType,e.sourceTimezone,e.calendarId].some(v=>v===unknown)||
   !Number.isInteger(e.collectionLimits.maxBarsPerRequest)||e.collectionLimits.maxBarsPerRequest>1000||
   !Number.isInteger(e.collectionLimits.requestsPerMinute)||
   !e.observedEarliestDate||!e.observedLatestDate||!Number.isSafeInteger(e.observedRows)||e.observedRows<1
  ))throw Error('Unverified historical provider cannot be activated');
 }
 return entries;
}

export function assertApprovedHistoricalSource(entries,approval){
 validateHistoricalProviderRegistry(entries);
 const e=entries.find(r=>r.providerId===approval?.provider&&r.instrument===approval.instrument&&r.nativeTimeframe===approval.timeframe);
 if(!e||e.activationStatus!=='enabled'||e.rightsStatus!=='approved'||
  e.sourceSymbol!==approval.sourceSymbol||e.upstreamSource!==approval.upstreamSource||
  e.priceBasis!==approval.priceBasis||e.volumeType!==approval.volumeType||
  e.sourceTimezone!==approval.sourceTimezone||e.calendarId!==approval.calendarId||
  e.rightsEvidenceRef!==approval.rightsEvidence||e.availabilityEvidenceRef!==approval.availabilityEvidence
 )throw Error('Historical source is not approved in reviewed registry');
 return e;
}

validateHistoricalProviderRegistry(HISTORICAL_PROVIDER_REGISTRY);
