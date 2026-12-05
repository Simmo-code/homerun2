// TopBar v4 — collapsible top-left corner menu with map layers
import { useState, useCallback, useRef, useEffect } from 'react'
import L from 'leaflet'

const TILE_LAYERS = {
  street:    { name: 'Street',    emoji: '🗺️', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' },
  satellite: { name: 'Satellite', emoji: '🛰️', url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}' },
  topo:      { name: 'Topo',      emoji: '⛰️', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png' },
}

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
]

// Haversine distance in metres
function haversineDist(lat1, lon1, lat2, lon2) {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}

function fmtNearbyDist(m) {
  if (m < 1000) return `${Math.round(m)}m`
  return `${(m/1000).toFixed(1)}km`
}

function fmtWalkMins(m) {
  const mins = Math.max(1, Math.round(m / 80))
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const rm = mins % 60
  return rm > 0 ? `${h}h ${rm}m` : `${h}h`
}

export default function TopBar({ from, scanState, onShare, onReset, onRetry, mapRef }) {
  const [open,        setOpen]        = useState(false)
  const [activeLayer, setActiveLayer] = useState('street')
  const [nearbyPlaces,setNearbyPlaces]=useState(null)
  const [nearbyLoading,setNearbyLoading]=useState(false)
  const [nearbyError,setNearbyError]=useState('')
  const [showFacilities,setShowFacilities]=useState(false)
  const [filter,setFilter]=useState('all')
  const [toolbarOpen,setToolbarOpen]=useState(false)
  const [panelOpen,setPanelOpen]=useState(false)
  const [searchRadius,setSearchRadius]=useState(1500)
  const [source,setSource]=useState('')
  const cacheRef=useRef(new Map())
  const abortRef=useRef(null)
  const nearbyMarkersRef=useRef([])
  const requestRef=useRef(0)
  const categories={
    food:{label:'Food & drink',icon:'🍺',color:'#f59e0b'},
    shops:{label:'Shops',icon:'🛒',color:'#22c55e'},
    facilities:{label:'Facilities',icon:'🚻',color:'#a78bfa'},
    stay:{label:'Accommodation',icon:'🏨',color:'#60a5fa'}
  }
  const clearNearbyMarkers=useCallback(()=>{
    nearbyMarkersRef.current.forEach(m=>m.remove())
    nearbyMarkersRef.current=[]
  },[])
  const findNearbyPlaces=useCallback(async(category='all',force=false)=>{
    if(!from)return
    const request=++requestRef.current
    abortRef.current?.abort()
    const controller=new AbortController()
    abortRef.current=controller
    const key=from.lat+','+from.lon+':'+category
    if(!force&&cacheRef.current.has(key)){
      const cached=cacheRef.current.get(key)
      setNearbyPlaces(cached.places);setSource(cached.source||'');setSearchRadius(cached.radius);setNearbyError('');setNearbyLoading(false);return
    }
    setNearbyLoading(true);setNearbyError('');setNearbyPlaces(null);setSearchRadius(1500);setSource('')
    const tags={
      food:['["amenity"~"^(pub|bar|cafe|restaurant|fast_food)$"]'],
      shops:['["shop"~"^(convenience|supermarket|general|bakery|chemist)$"]'],
      facilities:['["amenity"~"^(toilets|drinking_water|atm|pharmacy|internet_cafe)$"]'],
      stay:['["tourism"~"^(hotel|guest_house|hostel|motel)$"]']
    }
    const selectors=category==='all'?Object.values(tags).flat():tags[category]
    try{
      let places=[],radius=1500,provider='Live OpenStreetMap'
      try {
        if(from.lat>=49&&from.lat<=61&&from.lon>=-9&&from.lon<=3){
          const base=import.meta.env.BASE_URL+'amenities/'
          const read=async file=>{
            const res=await fetch(base+file+'.json',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])})
            if(!res.ok)throw Error('Local amenities HTTP '+res.status)
            return res.json()
          }
          const index=await read('index')
          const keys=new Set(index.tiles)
          const dy=5000/110000,dx=dy/Math.max(.1,Math.cos(from.lat*Math.PI/180))
          const files=[]
          for(let y=Math.floor((from.lat-dy)*4);y<=Math.floor((from.lat+dy)*4);y++)
            for(let x=Math.floor((from.lon-dx)*4);x<=Math.floor((from.lon+dx)*4);x++){
              const key=y+'_'+x;if(keys.has(key))files.push(key)
            }
          const rows=(await Promise.all(files.map(read))).flat()
          const candidates=rows.filter(r=>category==='all'||r[4]===category).map(r=>({id:r[0],lat:r[1],lon:r[2],name:r[3],category:r[4],type:r[5],hours:r[6],dist:haversineDist(from.lat,from.lon,r[1],r[2])})).filter(p=>p.dist<=5000).sort((a,b)=>a.dist-b.dist)
          if(candidates.length){
            radius=candidates.some(p=>p.dist<=1500)?1500:5000
            places=candidates.filter(p=>p.dist<=radius)
            provider='Hosted OpenStreetMap data · '+index.generated
          }
        }
      }catch(e){console.warn('Hosted amenities unavailable',e.message)}
      if(controller.signal.aborted)return

      for(const distance of (places.length?[]:[1500,5000])){
        radius=distance
        if(request!==requestRef.current)return
        setSearchRadius(distance)
        const delta=distance/111000,dx=delta/Math.max(0.1,Math.cos(from.lat*Math.PI/180))
        const bbox=[from.lat-delta,from.lon-dx,from.lat+delta,from.lon+dx].join(',')
        const query='[out:json][timeout:10];('+selectors.map(t=>'nwr'+t+'('+bbox+')').join(';')+';);out tags center;'
        const attempts=OVERPASS_MIRRORS.map(async mirror=>{
          const res=await fetch(mirror+'?data='+encodeURIComponent(query),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(13000)])})
          if(!res.ok)throw Error('HTTP '+res.status)
          const data=await res.json()
          if(!Array.isArray(data.elements)||data.remark)throw Error('Incomplete facilities response')
          return data
        })
        let data
        try{data=await Promise.any(attempts.map(p=>p.then(d=>{if(!d.elements.length)throw Error('Empty');return d})))}
        catch{const settled=await Promise.allSettled(attempts);data=settled.find(s=>s.status==='fulfilled')?.value;if(!data)throw Error('Facilities servers unavailable. Tap retry or open Google Maps.')}
        if(controller.signal.aborted)return
        places=data.elements.map(el=>{
          const t=el.tags||{},lat=el.lat??el.center?.lat,lon=el.lon??el.center?.lon
          if(!Number.isFinite(lat)||!Number.isFinite(lon))return null
          const type=t.amenity||t.shop||t.tourism||'facility'
          const category=t.tourism?'stay':t.shop?'shops':/^(pub|bar|cafe|restaurant|fast_food)$/.test(type)?'food':'facilities'
          return {id:el.type+':'+el.id,lat,lon,dist:haversineDist(from.lat,from.lon,lat,lon),name:t.name||t.brand||type.replaceAll('_',' '),category,type,hours:t.opening_hours||null}
        }).filter(p=>p&&p.dist<=distance).sort((a,b)=>a.dist-b.dist)
        if(places.length)break
      }
      const unique=[]
      for(const p of places){if(!unique.some(q=>q.name===p.name&&q.category===p.category&&haversineDist(p.lat,p.lon,q.lat,q.lon)<35))unique.push(p)}
      const limited=Object.keys(tags).flatMap(k=>unique.filter(p=>p.category===k).slice(0,12)).sort((a,b)=>a.dist-b.dist)
      if(request===requestRef.current){cacheRef.current.set(key,{places:limited,radius,source:provider});setSource(provider);setSearchRadius(radius);setNearbyPlaces(limited)}
    }catch(e){if(request===requestRef.current&&!controller.signal.aborted)setNearbyError(e.message)}
    finally{controller.abort();if(request===requestRef.current)setNearbyLoading(false)}
  },[from])
  const chooseCategory=(key)=>{
    setFilter(key);setShowFacilities(true);setPanelOpen(true);setOpen(false);findNearbyPlaces(key)
  }
  const hideFacilities=()=>{
    requestRef.current++;abortRef.current?.abort();setNearbyLoading(false);setShowFacilities(false);setPanelOpen(false);setToolbarOpen(false)
  }
  useEffect(()=>{
    requestRef.current++;abortRef.current?.abort();cacheRef.current.clear()
    clearNearbyMarkers()
    setNearbyPlaces(null);setNearbyError('');setNearbyLoading(false);setShowFacilities(false);setPanelOpen(false);setToolbarOpen(false)
    return ()=>{requestRef.current++;abortRef.current?.abort();clearNearbyMarkers()}
  },[from?.lat,from?.lon,clearNearbyMarkers])
  const visiblePlaces=(nearbyPlaces||[]).filter(p=>filter==='all'||p.category===filter)
  useEffect(()=>{
    clearNearbyMarkers()
    const map=mapRef?.current
    if(!map||!showFacilities||!from)return
    visiblePlaces.forEach(p=>{
      const cfg=categories[p.category]
      const icon=L.divIcon({className:'',html:'<div style="width:32px;height:32px;border-radius:9px;background:#142333;border:2px solid '+cfg.color+';display:grid;place-items:center;font-size:18px">'+cfg.icon+'</div>',iconSize:[32,32],iconAnchor:[16,16]})
      const popup=document.createElement('div')
      const title=document.createElement('strong');title.textContent=p.name;popup.append(title)
      const info=document.createElement('div');info.textContent=fmtNearbyDist(p.dist)+' straight-line · approx '+fmtWalkMins(p.dist)+' walk';popup.append(info)
      const hours=document.createElement('div');hours.textContent=p.hours?'Listed hours: '+p.hours:'Opening hours unavailable';popup.append(hours)
      const link=document.createElement('a');link.textContent='Walking directions';link.href='https://www.google.com/maps/dir/?api=1&origin='+from.lat+','+from.lon+'&destination='+p.lat+','+p.lon+'&travelmode=walking';link.target='_blank';link.rel='noopener noreferrer';popup.append(link)
      nearbyMarkersRef.current.push(L.marker([p.lat,p.lon],{icon,zIndexOffset:350}).bindPopup(popup).addTo(map))
    })
    return clearNearbyMarkers
  },[nearbyPlaces,filter,showFacilities,from,mapRef,clearNearbyMarkers])

  const isLive     = scanState === 'done' && from
  const isScanning = scanState === 'scanning'

  const switchLayer = (key) => {
    const map = mapRef?.current
    if (!map) return
    map.eachLayer(l => { if (l._url) map.removeLayer(l) })
    L.tileLayer(TILE_LAYERS[key].url, {
      attribution: key === 'satellite' ? 'Tiles © Esri' : key === 'topo' ? '© OpenStreetMap contributors, © OpenTopoMap (CC-BY-SA)' : '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      maxZoom: 19,
    }).addTo(map)
    setActiveLayer(key)
  }

  return (
    <>
      {/* Top-left status pill + menu button */}
      <div style={{
        position: 'fixed', top: '10px', left: '10px', zIndex: 900,
        display: 'flex', alignItems: 'center', gap: '6px',
      }}>
        {/* Hamburger / close button */}
        <button
          onClick={() => setOpen(o => !o)}
          style={{
            width: '38px', height: '38px', borderRadius: '10px',
            background: 'rgba(13,20,32,0.95)', backdropFilter: 'blur(14px)',
            border: `1px solid ${open ? 'var(--cyan)' : 'var(--border-default)'}`,
            color: 'var(--cyan)', cursor: 'pointer',
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', gap: '4px', flexShrink: 0,
            boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
            transition: 'border-color 0.15s',
          }}
        >
          {open ? (
            <span style={{ fontSize: '18px', lineHeight: 1 }}>✕</span>
          ) : (
            <>
              <div style={{ width: '16px', height: '2px', borderRadius: '1px', background: 'var(--cyan)' }}/>
              <div style={{ width: '12px', height: '2px', borderRadius: '1px', background: 'var(--cyan)' }}/>
              <div style={{ width: '16px', height: '2px', borderRadius: '1px', background: 'var(--cyan)' }}/>
            </>
          )}
        </button>

        {/* Logo pill */}
        <div style={{
          height: '38px', padding: '0 12px',
          background: 'rgba(13,20,32,0.95)', backdropFilter: 'blur(14px)',
          border: '1px solid var(--border-default)',
          borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '8px',
          boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
        }}>
          <span style={{
            fontFamily: 'var(--font-ui)', fontWeight: 900, fontSize: '14px',
            letterSpacing: '1px', color: 'var(--cyan)', textTransform: 'uppercase',
            userSelect: 'none',
          }}>
            GET ME <span style={{ color: 'var(--amber)' }}>HOME</span>
          </span>

          {isScanning && (
            <>
              <div style={{ width: '1px', height: '14px', background: 'var(--border-default)' }}/>
              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <div style={{
                  width: '8px', height: '8px',
                  border: '2px solid var(--cyan)', borderTopColor: 'transparent',
                  borderRadius: '50%', animation: 'spin 0.8s linear infinite',
                }}/>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '9px', color: 'var(--cyan)', letterSpacing: '2px' }}>
                  SCANNING
                </span>
              </div>
            </>
          )}
          {isLive && (
            <>
              <div style={{ width: '1px', height: '14px', background: 'var(--border-default)' }}/>
              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <div style={{ width: '7px', height: '7px', borderRadius: '50%', background: 'var(--live)', animation: 'liveDot 2s infinite' }}/>
                <span style={{ fontFamily: 'var(--font-ui)', fontSize: '11px', fontWeight: 600, color: 'var(--live)' }}>LIVE</span>
              </div>
            </>
          )}
        </div>
      </div>

      {from&&!open&&<div style={{position:'fixed',top:58,left:10,right:10,zIndex:890,display:'flex',gap:5,flexWrap:'wrap'}}>
        <button aria-expanded={toolbarOpen} onClick={()=>{if(toolbarOpen){setToolbarOpen(false);setPanelOpen(false)}else setToolbarOpen(true)}} style={{padding:'9px 12px',borderRadius:9,border:'1px solid #526379',background:'#142333',color:'white',fontSize:14}}>📍 Nearby {toolbarOpen?'▴':'▾'}</button>
        {!toolbarOpen&&showFacilities&&<button onClick={()=>setPanelOpen(p=>!p)} style={{padding:'9px 12px',borderRadius:9,background:'#142333',color:'white',border:'1px solid #526379'}}>{panelOpen?'Hide':'Show'} results</button>}
        {toolbarOpen&&<><a href={'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent('shops and restaurants near '+from.lat+','+from.lon)} target="_blank" rel="noopener noreferrer" style={{padding:'8px 10px',background:'#142333',color:'#67e8f9',border:'1px solid #526379',borderRadius:9,fontSize:13}}>🗺 Google Maps</a><button onClick={hideFacilities} style={{padding:'8px 10px',borderRadius:9,border:'1px solid #526379',background:!showFacilities?'#087b91':'#142333',color:'white',fontSize:13}}>🚆 Transport</button>
        {Object.entries(categories).map(([key,cfg])=><button key={key} onClick={()=>{chooseCategory(key);setToolbarOpen(false)}} style={{padding:'8px 9px',borderRadius:9,border:'1px solid '+cfg.color,background:showFacilities&&filter===key?'#34465a':'#142333',color:'white',fontSize:13}}>{cfg.icon} {cfg.label}</button>)}</>}
      </div>}
      {from&&showFacilities&&panelOpen&&!open&&<section style={{position:'fixed',top:toolbarOpen?184:108,left:10,right:10,maxWidth:440,maxHeight:'36dvh',overflowY:'auto',zIndex:889,background:'#101b2a',border:'1px solid #526379',borderRadius:12,padding:12,color:'white',boxShadow:'0 4px 16px #0008'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:6,marginBottom:8}}>
          <strong style={{fontSize:16}}>{filter==='all'?'Nearby facilities':categories[filter]?.label}</strong>
          <button onClick={()=>chooseCategory('all')} style={{padding:7,background:'#203044',color:'white',border:'1px solid #526379',borderRadius:6}}>All</button>
          <button onClick={()=>findNearbyPlaces(filter,true)} disabled={nearbyLoading} style={{padding:7,background:'#203044',color:'white',border:'1px solid #526379',borderRadius:6}}>↻</button>
          <button aria-label="Hide results, keep map markers" onClick={()=>setPanelOpen(false)} style={{padding:7,background:'#203044',color:'white',border:'1px solid #526379',borderRadius:6}}>▾</button>
          <button aria-label="Close facilities and remove markers" onClick={hideFacilities} style={{padding:7,background:'#203044',color:'white',border:'1px solid #526379',borderRadius:6}}>✕</button>
        </div>
        {nearbyLoading?<p>Searching within {searchRadius/1000} km…</p>:nearbyError?<p role="alert">{nearbyError}</p>:visiblePlaces.length===0?<p>No mapped facilities found within {searchRadius/1000} km.</p>:visiblePlaces.map(p=><button key={p.id} onClick={()=>{mapRef?.current?.flyTo([p.lat,p.lon],16);nearbyMarkersRef.current.find(m=>m.getLatLng().lat===p.lat&&m.getLatLng().lng===p.lon)?.openPopup();setPanelOpen(false)}} style={{display:'flex',width:'100%',gap:10,background:'transparent',border:'none',borderBottom:'1px solid #34465a',padding:'10px 0',color:'white',textAlign:'left',cursor:'pointer'}}>
          <span style={{fontSize:20}}>{categories[p.category].icon}</span><span style={{flex:1}}><strong style={{fontSize:15}}>{p.name}</strong><br/><span style={{fontSize:12,color:'#bac6d6'}}>{p.hours?'Listed hours: '+p.hours:'Hours unavailable'}</span></span><span style={{fontSize:13,textAlign:'right'}}>{fmtNearbyDist(p.dist)}<br/>~{fmtWalkMins(p.dist)}</span>
        </button>)}
        <a style={{display:'block',padding:'10px 0',color:'#67e8f9'}} target="_blank" rel="noopener noreferrer" href={'https://www.google.com/maps/search/'+encodeURIComponent(({food:'pubs cafes restaurants',shops:'supermarkets',facilities:'public toilets',stay:'hotels',all:'nearby amenities'})[filter]||'nearby amenities')+'/@'+from.lat+','+from.lon+',15z'}>Search this area in Google Maps ↗</a>
        {source&&<div style={{fontSize:12,color:'#67e8f9',marginTop:6}}>{source}</div>}
        <div style={{fontSize:11,color:'#bac6d6',marginTop:8}}>Distances are straight-line; walking times are estimates. Opening hours are mapped information, not live. © OpenStreetMap contributors</div>
      </section>}

      {/* Dropdown menu */}
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 894 }}/>

          <div style={{
            position: 'fixed', top: '58px', left: '10px', zIndex: 895,
            background: 'rgba(13,20,32,0.98)', backdropFilter: 'blur(20px)',
            border: '1px solid var(--border-default)',
            borderRadius: '12px', overflow: 'hidden',
            boxShadow: '0 8px 32px rgba(0,0,0,0.7)',
            minWidth: '220px',
            animation: 'fadeUp 0.15s ease',
          }}>

            {/* Location info */}
            {from && (
              <div style={{
                padding: '12px 14px', borderBottom: '1px solid var(--border-subtle)',
                fontFamily: 'var(--font-mono)', fontSize: '10px', color: 'var(--text-muted)',
                lineHeight: 1.6,
              }}>
                <div style={{ color: 'var(--cyan)', letterSpacing: '1px', marginBottom: '3px' }}>📍 LANDED AT</div>
                <div style={{ color: 'var(--text-primary)', fontSize: '12px', fontWeight: 600 }}>
                  {from.name?.split(',')[0]}
                </div>
                <div style={{ fontSize: '10px' }}>
                  {from.lat?.toFixed(4)}, {from.lon?.toFixed(4)}
                </div>
              </div>
            )}

            {/* Map layers section */}
            <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-subtle)' }}>
              <div style={{
                fontFamily: 'var(--font-mono)', fontSize: '9px',
                color: 'var(--text-muted)', letterSpacing: '2px', marginBottom: '8px',
              }}>MAP STYLE</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                {Object.entries(TILE_LAYERS).map(([key, layer]) => (
                  <button
                    key={key}
                    onClick={() => switchLayer(key)}
                    style={{
                      padding: '8px 10px', borderRadius: '8px', cursor: 'pointer',
                      border: activeLayer === key
                        ? '1px solid var(--cyan)'
                        : '1px solid var(--border-subtle)',
                      background: activeLayer === key
                        ? 'rgba(0,229,255,0.1)'
                        : 'var(--surface-2)',
                      color: activeLayer === key ? 'var(--cyan)' : 'var(--text-secondary)',
                      fontFamily: 'var(--font-ui)', fontSize: '12px', fontWeight: 600,
                      display: 'flex', alignItems: 'center', gap: '6px',
                      transition: 'all 0.1s',
                    }}
                  >
                    <span>{layer.emoji}</span>
                    {layer.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Menu items */}
            {[
              from && scanState === 'done' && { icon: '📡', label: 'Rescan Transport', action: () => { onRetry?.(); setOpen(false) } },
              from && { icon: '🍺', label: 'Nearby facilities', action: () => {setToolbarOpen(true);chooseCategory('all')}},
              from && { icon: '📍', label: 'Centre on Me', action: () => {
                const map = mapRef?.current
                if (map && from) map.flyTo([from.lat, from.lon], 15, { duration: 0.8 })
                setOpen(false)
              }},
              from && { icon: '🗺️', label: 'Open in Google Maps', action: () => {
                window.open(`https://www.google.com/maps/search/?api=1&query=${from.lat},${from.lon}`, '_blank')
                setOpen(false)
              }},
              { icon: '📤', label: 'Share Location', action: () => { onShare?.(); setOpen(false) } },
              from && { icon: '🆘', label: 'Emergency — Share GPS', action: () => {
                const msg = `I need help. My location: https://www.google.com/maps?q=${from.lat},${from.lon}`
                if (navigator.share) {
                  navigator.share({ title: 'My Location', text: msg }).catch(() => {})
                } else {
                  navigator.clipboard?.writeText(msg)
                }
                setOpen(false)
              }, color: '#ef4444' },
              from && { icon: '🔄', label: 'Reset & Start Over', action: () => { hideFacilities(); clearNearbyMarkers(); setNearbyPlaces(null); onReset?.(); setOpen(false) }, color: '#6b7280' },
            ].filter(Boolean).map((item, i) => (
              <button
                key={i}
                onClick={item.action}
                style={{
                  width: '100%', padding: '12px 14px',
                  background: 'none', border: 'none',
                  borderBottom: '1px solid var(--border-faint)',
                  color: item.color || 'var(--text-primary)',
                  cursor: 'pointer', textAlign: 'left',
                  display: 'flex', alignItems: 'center', gap: '10px',
                  fontFamily: 'var(--font-ui)', fontSize: '14px', fontWeight: 600,
                  transition: 'background 0.1s',
                }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.04)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}
              >
                <span style={{ fontSize: '16px' }}>{item.icon}</span>
                {item.label}
              </button>
            ))}

            <div style={{
              padding: '8px 14px',
              fontFamily: 'var(--font-mono)', fontSize: '9px',
              color: 'var(--text-muted)', letterSpacing: '1px',
            }}>
              GET ME HOME v2.0 · Free &amp; Open
            </div>
          </div>
        </>
      )}
    </>
  )
}
