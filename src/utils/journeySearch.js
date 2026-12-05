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
  let results
  if(via){
   const first=await query(from,via,time,rail)
   const best=first.filter(j=>Number.isFinite(end(j))).sort((a,b)=>end(a)-end(b)).slice(0,2)
   results=await Promise.allSettled(best.map(async a=>{
    const second=await query(via,to,new Date(end(a)+10*60000),rail)
    return second.map(b=>({...b,legs:[...a.legs,...b.legs],walkDistance:(a.walkDistance||0)+(b.walkDistance||0),duration:(end(b)-new Date(a.legs[0].startTime).getTime())/1000,viaName:via.name}))
   }))
  }else{
   results=await Promise.allSettled([query(from,to,time),query(from,to,time,rail),...(alternatives?[query(from,to,new Date(time.getTime()+2*3600000),rail),query(from,to,new Date(time.getTime()+6*3600000),rail)]:[])])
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
