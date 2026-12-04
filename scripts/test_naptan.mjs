import fs from 'node:fs/promises'
import assert from 'node:assert/strict'
const root = process.argv[2] || 'dist'
const source = (await fs.readFile('src/utils/naptan.js','utf8')).replace('import.meta.env.BASE_URL', "'/homerun2/'")
globalThis.fetch = async url => {
  const file = root + '/' + url.split('/homerun2/')[1]
  try { const body = await fs.readFile(file,'utf8'); return {ok:true,json:async()=>JSON.parse(body)} }
  catch(e) { console.error('Missing or invalid asset:',file,e.message); return {ok:false,status:404} }
}
const {naptanNearby} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
const lat=56.502, lon=-2.71
const results = await Promise.allSettled(['bus','train'].map(mode=>naptanNearby(lat,lon,mode,mode==='bus'?16000:8000)))
for (let i=0;i<results.length;i++) {
 const r=results[i]; console.log(['bus','train'][i],r.status,r.status==='fulfilled'?r.value.map(x=>x.tags.name):String(r.reason))
}
assert(results.every(r=>r.status==='fulfilled' && r.value.length>0),'Carnoustie must return rail and expanded-radius bus locations')
