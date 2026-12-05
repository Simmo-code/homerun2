import { naptanNearby } from './naptan.js'
const endpoint='https://api.transitous.org/api/v1/plan'
const rail='RAIL,HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_FAST_RAIL,REGIONAL_RAIL'
const cache=new Map()
export async function nearbyRailStations(from){const rows=await naptanNearby(from.lat,from.lon,'train');return rows.map(s=>({lat:s.lat,lon:s.lon,name:s.tags.name,id:s.id}))}
export async function resolveRailStop(s,fetcher=fetch){
 const name=s.name.replace(/\s+(railway|rail|train) station$/i,'').replace(/\s+station$/i,'').trim();
 const r=await fetcher('https://api.transitous.org/api/v1/geocode?text='+encodeURIComponent(name)+'&lang=en',{signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('Station lookup HTTP '+r.status);
 const data=await r.json();
 const norm=n=>String(n||'').toLowerCase().replace(/\s+(railway|rail|train) station$/,'').replace(/\s+station$/,'').trim();
 const candidates=(Array.isArray(data)?data:[]).filter(p=>p.type==='STOP'&&p.id&&norm(p.name||p.label)===norm(name)&&Math.hypot((Number(p.lat)-s.lat)*111000,(Number(p.lon)-s.lon)*111000*Math.cos(s.lat*Math.PI/180))<700);
 if(!candidates.length)throw Error('No matching provider stop identifier');
 return candidates.sort((a,b)=>Math.hypot(a.lat-s.lat,a.lon-s.lon)-Math.hypot(b.lat-s.lat,b.lon-s.lon)).slice(0,2);
}
export async function searchJourneys(from,to,{alternatives=false,via=null,station=null,time=new Date()}={}){
 const key=JSON.stringify([from.lat,from.lon,to.lat,to.lon,alternatives,via,station,Math.floor(time.getTime()/120000)])
 if(cache.has(key))return cache.get(key)
 const run=async()=>{
  async function query(start,end,when,modes){
   const p=new URLSearchParams({fromPlace:start.stopId||start.lat+','+start.lon,toPlace:end.lat+','+end.lon,time:when.toISOString(),numItineraries:'8',searchWindow:'7200'})
   if(modes)p.set('transitModes',modes)
   const r=await fetch(endpoint+'?'+p,{signal:AbortSignal.timeout(25000)})
   if(!r.ok)throw Error('Routing API HTTP '+r.status)
   const d=await r.json()
   if(d.error)throw Error(String(d.error))
   return d.itineraries||d.plan?.itineraries||[]
  }
  const end=j=>new Date(j.legs?.at(-1)?.endTime).getTime()
  // Station-first alternatives: include access time and only accept journeys
  // whose first public transport leg boards at the selected station.
  const dist=(a,b)=>{const rad=Math.PI/180;const h=Math.sin((b.lat-a.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((b.lon-a.lon)*rad/2)**2;return 6371000*2*Math.asin(Math.sqrt(Math.min(1,h)))}
  const railLeg=l=>/RAIL|TRAIN|LONG_DISTANCE|SUBURBAN/.test(l.mode||'')
  const diagnostics=[]
  async function stationOptions(){
   let stations
   try{stations=station?[station]: (await nearbyRailStations(from)).slice(0,alternatives?3:2)}catch(e){diagnostics.push({station:'Nearby stations',status:'Lookup failed: '+e.message});return []}
   if(!stations.length)diagnostics.push({station:'Nearby stations',status:'No railway stations in the hosted lookup area'})
   const tasks=stations.flatMap((s,i)=>[...(dist(from,s)<=5000?[{s,mode:'WALK'}]:[]),...(dist(from,s)>1000?[{s,mode:'TAXI'}]:[])])
   const settled=await Promise.allSettled(tasks.map(async ({s,mode})=>{
    const report={station:s.name,mode,status:'Searching',returned:0,accepted:0};diagnostics.push(report)
    const d=dist(from,s)
    let distance=d*1.35,seconds=Math.ceil(distance/80)*60
    if(mode==='TAXI'){
     const r=await fetch('https://router.project-osrm.org/route/v1/driving/'+from.lon+','+from.lat+';'+s.lon+','+s.lat+'?overview=false',{signal:AbortSignal.timeout(10000)})
     if(!r.ok)throw Error('Taxi road route unavailable')
     const data=await r.json(),route=data.routes?.[0]
     if(!route)throw Error('Taxi road route unavailable')
     distance=route.distance;seconds=Math.ceil(route.duration*1.15)+600
    }
    const accessEnd=time.getTime()+seconds*1000
    const ready=new Date(accessEnd+5*60000)
    let journeys=[]
    try{const ids=await resolveRailStop(s);report.stopIds=ids.map(p=>p.id);const responses=await Promise.allSettled(ids.map(p=>query({...s,stopId:p.id},to,ready,rail)));if(responses.every(r=>r.status==='rejected'))throw Error(responses[0].reason.message);journeys=responses.flatMap(r=>r.status==='fulfilled'?r.value:[])}catch(e){report.lookupWarning='Identifier search failed: '+e.message+'; tried coordinates';try{journeys=await query(s,to,ready,rail)}catch(err){report.status='Routing failed: '+err.message;return []}}
    report.returned=journeys.length
    const accepted=journeys.filter(j=>{
     const first=j.legs?.find(l=>l.mode!=='WALK')
     if(!first||!railLeg(first)||!Number.isFinite(new Date(first.startTime).getTime())||new Date(first.startTime).getTime()<ready.getTime())return false
     const p=first.from
     const normal=n=>String(n||'').toLowerCase().replace(/\s+(railway|rail|train) station$/,'').replace(/\s+station$/,'').trim()
     if(report.stopIds?.includes(p?.stopId))return true
     if(normal(p?.name)===normal(s.name))return true
     return Number.isFinite(Number(p?.lat))&&Number.isFinite(Number(p?.lon))&&dist(s,{lat:Number(p.lat),lon:Number(p.lon)})<=500
    }).slice(0,3).map(j=>({...j,accessStation:s.name,accessMode:mode,accessEstimated:true,legs:[{mode,startTime:time.toISOString(),endTime:new Date(accessEnd).toISOString(),from:{...from,name:from.name||'Landing location'},to:s,distance,accessEstimated:true},...j.legs],walkDistance:(j.walkDistance||0)+(mode==='WALK'?distance:0),duration:(end(j)-time.getTime())/1000}))
    report.accepted=accepted.length;report.status=accepted.length?'Journeys found':journeys.length?'No returned journey boards at this station after access time':'Provider returned no onward journeys';return accepted
   }))
   settled.forEach((r,i)=>{if(r.status==='rejected'){const t=tasks[i];const report=diagnostics.find(d=>d.station===t.s.name&&d.mode===t.mode);if(report)report.status='Search failed: '+r.reason.message}})
   return settled.flatMap(r=>r.status==='fulfilled'?r.value:[])
  }
  let results
  if(via){
   const first=await query(from,via,time,rail)
   const best=first.filter(j=>Number.isFinite(end(j))).sort((a,b)=>end(a)-end(b)).slice(0,2)
   results=await Promise.allSettled(best.map(async a=>{
    const second=await query(via,to,new Date(end(a)+10*60000),rail)
    return second.map(b=>({...b,legs:[...a.legs,...b.legs],walkDistance:(a.walkDistance||0)+(b.walkDistance||0),duration:(end(b)-new Date(a.legs[0].startTime).getTime())/1000,viaName:via.name}))
   }))
  }else if(station){results=await Promise.allSettled([stationOptions()])
  }else{
   results=await Promise.allSettled([query(from,to,time),query(from,to,time,rail),stationOptions(),...(alternatives?[query(from,to,new Date(time.getTime()+2*3600000),rail),query(from,to,new Date(time.getTime()+6*3600000),rail)]:[])])
  }
  let candidates=results.flatMap(r=>r.status==='fulfilled'?r.value:[])
  if(!via&&!station&&!candidates.length&&results.some(r=>r.status==='fulfilled')&&!alternatives){
   try{candidates=await query(from,to,new Date(time.getTime()+6*3600000),rail)}catch{}
  }
  if(results.length&&results.every(r=>r.status==='rejected'))throw Error('Routing provider unavailable')
  const seen=new Set()
  const output=candidates.filter(j=>{
   if(!j.legs?.length)return false
   const k=JSON.stringify(j.legs.map(l=>[l.mode,l.startTime,l.endTime,l.from?.name,l.to?.name]))
   if(seen.has(k))return false
   seen.add(k);return true
  }).sort((a,b)=>end(a)-end(b))
  output.stationDiagnostics=diagnostics;return output
 }
 const promise=run()
 cache.set(key,promise)
 if(cache.size>20)cache.delete(cache.keys().next().value)
 try{return await promise}catch(e){cache.delete(key);throw e}
}
