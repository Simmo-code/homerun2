import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
const source=(await readFile(new URL('../src/utils/journeySearch.js',import.meta.url),'utf8')).replace("import { naptanNearby } from './naptan.js'","const naptanNearby=async()=>[]")
const {searchJourneys}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
const from={lat:56.502,lon:-2.71,name:'Carnoustie test location'}
const station={lat:56.497,lon:-2.706,name:'Carnoustie Rail Station',id:'test'}
const to={lat:50.848,lon:-1.125,name:'Portchester'}
const nativeFetch=globalThis.fetch
if(process.argv.includes('--live')){
 const result=await searchJourneys(from,to,{station})
 console.log('Live Carnoustie to Portchester:',JSON.stringify(result.stationDiagnostics))
 console.log('Accepted boarding stations:',result.map(j=>j.legs.find(l=>l.mode!=='WALK'&&l.mode!=='TAXI')?.from?.name))
 if(!result.length)process.exitCode=1
}else{
 const time=new Date('2026-12-05T12:00:00Z')
 let usedId=false
 globalThis.fetch=async url=>{
  const u=new URL(url)
  if(u.pathname.endsWith('/geocode'))return Response.json([{type:'STOP',id:'fixture-carnoustie',name:'Carnoustie',lat:station.lat,lon:station.lon}])
  assert.equal(u.searchParams.get('fromPlace'),'fixture-carnoustie')
  usedId=true
  const ready=new Date(u.searchParams.get('time')).getTime()
  assert.ok(ready>time.getTime()+5*60000)
  const leg={mode:'REGIONAL_RAIL',startTime:new Date(ready+600000).toISOString(),endTime:new Date(ready+3600000).toISOString(),from:{name:'Carnoustie',stopId:'fixture-carnoustie'},to:{name:'Portchester'}}
  return Response.json({itineraries:[{legs:[leg]},{legs:[{...leg,from:{name:'Dundee',lat:56.46,lon:-2.97}}]}]})
 }
 try{
  const result=await searchJourneys(from,to,{station,time})
  assert.ok(usedId)
  assert.equal(result.length,1)
  assert.equal(result[0].accessStation,station.name)
  assert.equal(result[0].legs[0].mode,'WALK')
  assert.equal(result.stationDiagnostics[0].returned,2)
  assert.equal(result.stationDiagnostics[0].accepted,1)
  console.log('PASS: station ID search, access allowance and rejection of wrong boarding station')
 }finally{globalThis.fetch=nativeFetch}
}
