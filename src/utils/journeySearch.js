import { naptanNearby } from './naptan.js'
const endpoint='https://api.transitous.org/api/v1/plan'
const rail='RAIL,HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_FAST_RAIL,REGIONAL_RAIL'
const cache=new Map()
export async function searchJourneys(from,to,{alternatives=false,via=null,time=new Date()}={}){
 const key=JSON.stringify([from.lat,from.lon,to.lat,to.lon,alternatives,via,Math.floor(time.getTime()/120000)])
 if(cache.has(key))return cache.get(key)
 const run=async()=>{
  async function query(start,end,when,modes){
   const p=new URLSearchParams({fromPlace:start.lat+','+start.lon,toPlace:end.lat+','+end.lon,time:when.toISOString(),numItineraries:'8',searchWindow:'7200'})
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
  async function stationOptions(){
   const rows=await naptanNearby(from.lat,from.lon,'train')
   const stations=rows.map(s=>({lat:s.lat,lon:s.lon,name:s.tags.name})).filter(s=>dist(from,s)>50).slice(0,alternatives?3:2)
   const tasks=stations.flatMap((s,i)=>[...(dist(from,s)<=5000?[{s,mode:'WALK'}]:[]),...(dist(from,s)>1000?[{s,mode:'TAXI'}]:[])])
   const settled=await Promise.allSettled(tasks.map(async ({s,mode})=>{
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
    const journeys=await query(s,to,ready,rail)
    return journeys.filter(j=>{
     const first=j.legs?.find(l=>l.mode!=='WALK')
     if(!first||!railLeg(first)||new Date(first.startTime).getTime()<ready.getTime())return false
     const p=first.from
     if(!Number.isFinite(p?.lat)||!Number.isFinite(p?.lon))return false
     return dist(s,p)<=500
    }).slice(0,3).map(j=>({...j,accessStation:s.name,accessMode:mode,accessEstimated:true,legs:[{mode,startTime:time.toISOString(),endTime:new Date(accessEnd).toISOString(),from:{...from,name:from.name||'Landing location'},to:s,distance,accessEstimated:true},...j.legs],walkDistance:(j.walkDistance||0)+(mode==='WALK'?distance:0),duration:(end(j)-time.getTime())/1000}))
   }))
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
  }else{
   results=await Promise.allSettled([query(from,to,time),query(from,to,time,rail),stationOptions(),...(alternatives?[query(from,to,new Date(time.getTime()+2*3600000),rail),query(from,to,new Date(time.getTime()+6*3600000),rail)]:[])])
  }
  let candidates=results.flatMap(r=>r.status==='fulfilled'?r.value:[])
  if(!via&&!candidates.length&&results.some(r=>r.status==='fulfilled')&&!alternatives){
   try{candidates=await query(from,to,new Date(time.getTime()+6*3600000),rail)}catch{}
  }
  if(results.length&&results.every(r=>r.status==='rejected'))throw Error('Routing provider unavailable')
  const seen=new Set()
  return candidates.filter(j=>{
   if(!j.legs?.length)return false
   const k=JSON.stringify(j.legs.map(l=>[l.mode,l.startTime,l.endTime,l.from?.name,l.to?.name]))
   if(seen.has(k))return false
   seen.add(k);return true
  }).sort((a,b)=>end(a)-end(b))
 }
 const promise=run()
 cache.set(key,promise)
 if(cache.size>20)cache.delete(cache.keys().next().value)
 try{return await promise}catch(e){cache.delete(key);throw e}
}
