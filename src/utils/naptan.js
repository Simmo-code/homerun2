const base = import.meta.env.BASE_URL + 'naptan/'
const cache = new Map()
function load(file) {
  if (!cache.has(file)) {
    cache.set(file, fetch(base + file + '.json', {signal: AbortSignal.timeout(12000)})
      .then(r => { if (!r.ok) throw new Error('NaPTAN HTTP ' + r.status); return r.json() })
      .catch(e => { cache.delete(file); throw e }))
  }
  return cache.get(file)
}
function distance(lat, lon, row) {
  const rad = Math.PI / 180
  const a = Math.sin((row[1]-lat)*rad/2)**2 + Math.cos(lat*rad)*Math.cos(row[1]*rad)*Math.sin((row[2]-lon)*rad/2)**2
  return 6371000*2*Math.asin(Math.sqrt(Math.min(1,a)))
}
export async function naptanNearby(lat, lon, mode, busRadius = 8000) {
  if (lat < 49 || lat > 61 || lon < -9 || lon > 3) return []
  let rows
  if (mode === 'train') rows = await load('rail')
  else {
    const index = new Set((await load('index')).map(String))
    const keys = []
    const dy = busRadius / 110000
    const dx = dy / Math.cos(lat*Math.PI/180)
    for (let y=Math.floor((lat-dy)*4);y<=Math.floor((lat+dy)*4);y++)
      for (let x=Math.floor((lon-dx)*4);x<=Math.floor((lon+dx)*4);x++) {
        const key=y+'_'+x
        if(index.has(key)) keys.push(key)
      }
    console.info('NaPTAN bus tile lookup', {lat, lon, keys, indexSize:index.size})
    const tiles = await Promise.allSettled(keys.map(async key => {
      try { return await load(key) } catch { return await load(key) }
    }))
    rows = tiles.flatMap(t => t.status === 'fulfilled' && Array.isArray(t.value) ? t.value : [])
    console.info('NaPTAN bus rows loaded', rows.length, rows.slice(0,2))
    if (!rows.length && tiles.some(t => t.status === 'rejected')) throw new Error('NaPTAN bus tiles unavailable')
  }
  const max = mode === 'train' ? 32000 : busRadius
  const found = rows.map(row => ({row, dist:distance(lat,lon,row)})).filter(x=>x.dist<=max).sort((a,b)=>a.dist-b.dist)
  if (mode === 'bus') console.info('NaPTAN bus stops within radius', found.length, rows.length ? Math.min(...rows.map(row=>distance(lat,lon,row))) : null)
  const unique = []
  for (const item of found) {
    if(mode==='train' && unique.some(x=>x.row[3]===item.row[3] && distance(x.row[1],x.row[2],item.row)<500)) continue
    unique.push(item)
    if(unique.length >= (mode==='train'?12:30)) break
  }
  return unique.map(({row})=>({type:'naptan',id:row[0],lat:row[1],lon:row[2],tags: mode==='train'?{railway:'station',name:row[3],source:'DfT NaPTAN'}:{highway:'bus_stop',name:row[3],ref:row[0],source:'DfT NaPTAN'}}))
}
