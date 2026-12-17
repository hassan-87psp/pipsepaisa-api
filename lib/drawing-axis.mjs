// Embedded beside the protected renderer. Project in the same logical-bar and
// price coordinates as the canvas (also handles session gaps and log scales).
export function createDrawingAxis({fibGeometry,advancedDrawingSegments}){
 const singles=new Set(['horizontal','horizontal-ray','crossline']);
 const zones=new Set(['rectangle','price-range','date-price-range']);
 const lines=new Set(['trendline','ray','extended','info-line']);
 const channels=new Set(['channel','flat-channel','disjoint-channel','regression-trend']);
 const fibs=new Set(['fibonacci','fib-extension','fib-channel','fib-fan','fib-pitchfan']);
 const supports=k=>singles.has(k)||zones.has(k)||lines.has(k)||channels.has(k)||fibs.has(k);
 function collect(rows,{project,priceAt,width,height,candles,active}){
  const out=[];
  for(const row of rows){
   const {kind,id,points,style:s={}}=row;
   if(!supports(kind)||s.hidden||s.priceLabels===false)continue;
   const [a,b,c]=points.map(project);
   if(!a||!singles.has(kind)&&!b)continue;
   const priority=id==='preview'?0:id===active?1:fibs.has(kind)?3:2;
   function add(role,price,color=row.color){
    if(Number.isFinite(price)&&price>0)out.push({id:id+':'+role,price,color,priority});
   }
   const right=(p,q)=>Math.abs(q.x-p.x)<.001?null:p.y+(width-p.x)*(q.y-p.y)/(q.x-p.x);
   if(singles.has(kind)){add('line',points[0].price);continue;}
   if(zones.has(kind)){
    add('upper',Math.max(points[0].price,points[1].price));
    add('lower',Math.min(points[0].price,points[1].price));continue;
   }
   if(lines.has(kind)){
    add('first',points[0].price);add('second',points[1].price);
    if(kind==='extended'||kind==='ray'&&b.x>a.x||kind==='trendline'&&['right','both'].includes(s.extension)){
     const y=right(a,b);if(y!==null)add('projected',priceAt(y));
    }
    continue;
   }
   if(kind==='fibonacci'||kind==='fib-extension'){
    const levels=fibGeometry(row,project,width)?.rows??[];
    levels.forEach((l,i)=>add('level-'+i,l.price,s.oneColor?row.color:l.color));continue;
   }
   // Finite channels use the rightmost end of their drawn boundaries.
   // The third parallel-channel handle sets an offset, not an absolute price.
   const end=(u,v)=>u.x>v.x?u.y:v.y;
   function band(first,last){
    add('upper',priceAt(Math.min(first,last)));
    add('middle',priceAt((first+last)/2));
    add('lower',priceAt(Math.max(first,last)));
   }
   if(kind==='channel'){
    if(!c||Math.abs(b.x-a.x)<.001)continue;
    const y=end(a,b),dy=c.y-a.y-(c.x-a.x)*(b.y-a.y)/(b.x-a.x);
    band(y,y+dy);continue;
   }
   const parts=advancedDrawingSegments(row,project,width,height,candles);
   if(kind==='flat-channel'||kind==='disjoint-channel'){
    if(parts.length===2)band(...parts.map(p=>end(p.a,p.b)));continue;
   }
   parts.forEach(({a,b,color,guide},i)=>{
    if(guide)return;
    if(kind==='fib-fan'||kind==='fib-pitchfan'){
     if(Math.abs(b.x-width)<.01)add('level-'+i,priceAt(b.y),color);
    }else add('level-'+i,priceAt(end(a,b)),color);
   });
  }
  return out;
 }
 function contrast(hex){
  const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]>.179?'#000000':'#ffffff';
 }
 // Coalesce equal ticks, favour the active tool and reserve room for native
 // price, countdown, studies and positions. LWC aligns the remaining labels
 // together; each view's coordinate always stays at the actual drawing price.
 function select(entries,{height,coordinate,step,digits,occupied,market}){
  const capacity=Math.max(0,Math.floor(height/20)-occupied.length),seen=new Set(),result=[];
  if(!capacity)return result;
  const unit=step>0?step:10**-digits;
  let precision=digits;
  while(precision<12&&Math.abs(unit-Number(unit.toFixed(precision)))>1e-12)precision++;
  for(const item of entries.sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id))){
   const y=coordinate(item.price);
   if(!Number.isFinite(y)||y<0||y>height)continue;
   const raw=item.price/unit,tick=Math.round(raw+Number.EPSILON*Math.abs(raw));
   const text=(tick*unit).toFixed(precision);
   if(seen.has(text))continue;
   seen.add(text);result.push({...item,text,y,ink:contrast(item.color)});
   if(result.length===capacity)break;
  }
  // v5.0.8 refreshes primitive views again after native alignment. Supply
  // an explicit text centre, independent of coordinate(), on that final paint.
  // Work outwards from the market. Nearby native labels occupy their own rows.
  const placed=[],overflow=[];
  for(const dir of [-1,1]){
   const side=y=>dir===1?y>market:y<=market;
   const blocked=occupied.filter(Number.isFinite).sort((a,b)=>dir*(a-b));
   let edge=dir*market;
   for(const label of result.filter(l=>side(l.y)).sort((a,b)=>dir*(a.y-b.y))){
    let center=Math.max(dir*Math.max(10,Math.min(height-10,label.y)),edge+20);
    for(const y of blocked)if(Math.abs(center-dir*y)<20)center=dir*y+20;
    const fixed=center*dir;
    if(fixed<10||fixed>height-10){overflow.push(label);continue;}
    edge=center;placed.push({...label,fixed});
   }
  }
  // At a pane edge use the closest free row on either side, keeping the
  // visual price order. Never clamp the actual tick to an unrelated price.
  for(const label of overflow){
   const taken=[market,...occupied,...placed.map(l=>l.fixed)].filter(Number.isFinite);
   const free=taken.flatMap(y=>[y-20,y+20]).filter(y=>y>=10&&y<=height-10&&taken.every(p=>Math.abs(p-y)>19.99));
   if(free.length)placed.push({...label,fixed:free.sort((a,b)=>Math.abs(a-label.y)-Math.abs(b-label.y))[0]});
  }
  const centers=placed.map(l=>l.fixed).sort((a,b)=>a-b);
  return placed.sort((a,b)=>a.y-b.y).map((l,i)=>({...l,fixed:centers[i]}));
 }
 return {supports,collect,select,contrast};
}
