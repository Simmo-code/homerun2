import { searchJourneys } from './journeySearch.js'
// ═══════════════════════════════════════════════
// HOMERUN v2 — Transport Scan Engine
// Discovers every possible way home from any point
// With live Darwin train verification + BODS live buses
// ═══════════════════════════════════════════════

import { naptanNearby } from './naptan.js'
import { enrichAllItineraries } from './darwinLive.js'
import { fetchLiveBuses, matchBusesToStops } from './bodsLiveBus.js'

const NOMINATIM  = 'https://nominatim.openstreetmap.org'
const OSRM       = 'https://router.project-osrm.org'
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]

async function overpassQuery(query) {
  let empty = null
  for (const mirror of OVERPASS_MIRRORS) {
    try {
      const res = await fetch(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(22000),
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const data = await res.json()
      if (!Array.isArray(data.elements) || data.remark) throw new Error(data.remark || 'Invalid response')
      if (data.elements.length) return data
      empty = data
    } catch (err) {
      console.warn('Overpass mirror failed:', mirror, err.message)
    }
  }
  if (empty) return empty
  throw new Error('Transport data servers unavailable')
}
const TRANSITOUS = 'https://api.transitous.org/api/v1'
const UA         = { 'User-Agent': 'HOMERUN-v2/1.0 (transit-navigator)' }

// ── Geocoding ──────────────────────────────────

const reverseCache = {}
export async function reverseGeocode(lat, lon) {
  const key = lat.toFixed(3) + ',' + lon.toFixed(3)
  if (reverseCache[key]) return reverseCache[key]
  const r = await fetch(`${NOMINATIM}/reverse?lat=${lat}&lon=${lon}&format=json&addressdetails=1`, { headers: UA })
  return r.json()
}

export async function geocodeSearch(query) {
  if (!query || query.length < 2) return []
  try {
    const r = await fetch(
      `${NOMINATIM}/search?q=${encodeURIComponent(query)}&format=json&limit=8&addressdetails=1&countrycodes=gb`,
      { headers: UA }
    )
    const data = await r.json()
    return data.map(d => {
      const addr = d.address || {}
      const parts = d.display_name.split(',').map(p => p.trim())
      // For stations show name + town
      const isStation = d.type === 'station' || d.class === 'railway' || parts[0].toLowerCase().includes('station')
      const name = isStation
        ? parts.slice(0, 2).join(', ')
        : parts.slice(0, 3).join(', ')
      return {
        name,
        display_name: d.display_name,
        lat: parseFloat(d.lat),
        lon: parseFloat(d.lon),
        type: d.type,
      }
    })
  } catch { return [] }
}

// ── Walking distance via OSRM ──────────────────

export async function walkingRoute(fromLat, fromLon, toLat, toLon) {
  try {
    const r = await fetch(`${OSRM}/route/v1/walking/${fromLon},${fromLat};${toLon},${toLat}?overview=full&geometries=geojson&steps=false`)
    const d = await r.json()
    if (d.code !== 'Ok') return null
    return {
      duration: d.routes[0].duration,
      distance: d.routes[0].distance,
      geometry: d.routes[0].geometry,
    }
  } catch { return null }
}

export async function drivingRoute(fromLat, fromLon, toLat, toLon) {
  try {
    const r = await fetch(`${OSRM}/route/v1/driving/${fromLon},${fromLat};${toLon},${toLat}?overview=full&geometries=geojson`)
    const d = await r.json()
    if (d.code !== 'Ok') return null
    return { duration: d.routes[0].duration, distance: d.routes[0].distance, geometry: d.routes[0].geometry }
  } catch { return null }
}

// ── Transitous live departures ─────────────────

export async function fetchLiveDepartures(lat, lon) {
  try {
    const now  = new Date()
    const date = now.toISOString().split('T')[0]
    const time = now.toTimeString().slice(0, 5)
    const r    = await fetch(`${TRANSITOUS}/stoptimes?lat=${lat}&lon=${lon}&radius=500&time=${time}&date=${date}&numDepartures=8`)
    if (!r.ok) return null
    return r.json()
  } catch { return null }
}

export async function fetchTransitRoute(from,to) {
  try { return {itineraries:await searchJourneys(from,to)} }
  catch(e){console.warn('Journey search failed',e.message);return {routingError:true,itineraries:[]}}
}

// ── Overpass deep scan ─────────────────────────
// Scans for ALL transport infrastructure in expanding rings

export async function deepScan(lat, lon) {
  const query = (selectors) => overpassQuery('[out:json][timeout:18];(' + selectors.join(';') + ';);out body center;')
  const nearby = async (tags, radii) => {
    for (const radius of radii) {
      const data = await query(tags.map(tag => 'nwr' + tag + '(around:' + radius + ',' + lat + ',' + lon + ')'))
      if (data.elements.length || radius === radii[radii.length - 1]) return data.elements
    }
  }
  const primary = async (mode, tags, radii) => {
    try { const rows = await naptanNearby(lat, lon, mode); if (rows.length) return rows } catch (e) { console.warn('NaPTAN unavailable', mode, e.message) }
    try { const rows = await nearby(tags, radii); if (rows.length || mode !== 'bus') return rows } catch (e) { if (mode !== 'bus') throw e }
    const expanded = await naptanNearby(lat, lon, 'bus', 16000)
    if (!expanded.length) throw new Error('No bus data available from either source')
    return expanded
  }
  const groups = await Promise.allSettled([
    primary('bus', ['["highway"="bus_stop"]','["public_transport"="platform"]["bus"="yes"]','["amenity"="bus_station"]'], [2500,8000]),
    primary('train', ['["railway"="station"]','["railway"="halt"]'], [8000,32000]),
    query(['["railway"="tram_stop"]','["railway"="subway_entrance"]','["amenity"="taxi"]','["amenity"="car_rental"]','["amenity"="car_sharing"]','["amenity"="bicycle_rental"]','["amenity"="ferry_terminal"]','["aeroway"="aerodrome"]','["aeroway"="helipad"]','["amenity"="coach_stop"]','["leisure"="slipway"]','["amenity"="charging_station"]["motorcar"="yes"]'].map(tag => 'nwr' + tag + '(around:8000,' + lat + ',' + lon + ')')).then(data => data.elements)
  ])
  if (groups.every(g => g.status === 'rejected')) throw new Error('All transport searches failed')
  const seen = new Set()
  const elements = groups.flatMap(g => g.status === 'fulfilled' ? g.value : []).filter(el => {
    const key = el.type + ':' + el.id
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).map(el => ({...el, lat: el.lat ?? el.center?.lat, lon: el.lon ?? el.center?.lon}))
  const results = classifyResults(elements, lat, lon)
  Object.defineProperty(results, 'scanWarnings', {value: groups.flatMap((g,i) => g.status === 'rejected' ? [['Bus stops','Railway stations','Other transport'][i]] : []), enumerable: false})
  return results
}

// Also scan for local taxi companies by name/phone
export async function scanLocalTaxis(lat, lon) {
  const query = `
[out:json][timeout:15];
(
  node["amenity"="taxi"](around:5000,${lat},${lon});
  way["amenity"="taxi"](around:5000,${lat},${lon});
  node["office"="taxi"](around:5000,${lat},${lon});
  node["shop"="taxi"](around:5000,${lat},${lon});
);
out body center;
`
  try {
    const data = await overpassQuery(query)
    return (data.elements || [])
      .filter(el => el.tags)
      .map(el => {
        const clat = el.lat || el.center?.lat
        const clon = el.lon || el.center?.lon
        return {
          id: el.id,
          name: el.tags.operator || el.tags.name || el.tags.brand || 'Local Taxi',
          phone: el.tags.phone || el.tags['contact:phone'] || el.tags['contact:mobile'] || null,
          website: el.tags.website || el.tags['contact:website'] || null,
          lat: clat, lon: clon,
          dist: haversine(lat, lon, clat, clon),
        }
      })
      .filter(t => t.lat && t.phone)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 6)
  } catch {
    return []
  }
}

function classifyResults(elements, lat, lon) {
  const results = emptyResults()

  elements.forEach(el => {
    if (!el.lat || !el.lon || !el.tags) return
    const dist = haversine(lat, lon, el.lat, el.lon)
    const tags = el.tags
    const base = {
      id: el.id, lat: el.lat, lon: el.lon, dist,
      name: tags.name || tags.ref || tags.operator || null,
      tags,
    }

    // Bus stops
    if (tags.highway === 'bus_stop' || (tags.public_transport && tags.bus === 'yes')) {
      results.bus.push({
        ...base,
        type: 'bus', icon: '🚌', color: 'var(--bus)',
        label: base.name || 'Bus Stop',
        routes: tags.route_ref || tags.ref || '',
        ref: tags.ref || tags.local_ref || '',
        operator: tags.operator || '',
        departures: [],
      })
    }
    // Bus stations
    else if (tags.amenity === 'bus_station') {
      results.bus.push({
        ...base, type: 'bus_station', icon: '🚌', color: 'var(--bus)',
        label: base.name || 'Bus Station',
        isStation: true, departures: [],
      })
    }
    // Train
    else if (tags.railway === 'station' || tags.railway === 'halt') {
      // Check if it looks like a real mainline station
      const networkTags = (tags.network || tags.operator || tags.usage || tags.service || '').toLowerCase()
      const isMainline = !networkTags || 
        /national rail|network rail|south western|southern|thameslink|great western|avanti|crosscountry|chiltern|c2c|gatwick|stansted|transpennine|northern|east midlands|greater anglia|southeastern|transport for wales|scotrail|caledonian/i.test(networkTags) ||
        tags.usage === 'main' || tags.usage === 'branch' ||
        tags['railway:ref'] // Has a CRS-like reference
      results.train.push({
        ...base,
        type: 'train',
        icon: '🚆',
        color: 'var(--train)',
        label: base.name || 'Railway Station',
        lines: tags['railway:ref'] || tags.network || '',
        operator: tags.operator || '',
        departures: [],
      })
    }
    // Tram
    else if (tags.railway === 'tram_stop') {
      results.tram.push({
        ...base, type: 'tram', icon: '🚋', color: 'var(--coach)',
        label: base.name || 'Tram Stop',
        network: tags.network || '',
        departures: [],
      })
    }
    // Metro/Underground
    else if (tags.railway === 'subway_entrance' || tags.station === 'subway') {
      results.metro.push({
        ...base, type: 'metro', icon: '🚇', color: 'var(--cyan)',
        label: base.name || 'Metro Station',
        departures: [],
      })
    }
    // Taxi ranks
    else if (tags.amenity === 'taxi') {
      results.taxi.push({
        ...base, type: 'taxi', icon: '🚕', color: 'var(--taxi)',
        label: base.name || tags.operator || 'Taxi Rank',
        phone: tags.phone || tags['contact:phone'] || null,
        operator: tags.operator || '',
      })
    }
    // Car rental
    else if (tags.amenity === 'car_rental') {
      results.car.push({
        ...base, type: 'car_rental', icon: '🚗', color: 'var(--car)',
        label: base.name || 'Car Rental',
        operator: tags.operator || tags.brand || '',
        phone: tags.phone || null,
        website: tags.website || null,
      })
    }
    // Car share
    else if (tags.amenity === 'car_sharing') {
      results.car.push({
        ...base, type: 'car_share', icon: '🔑', color: 'var(--car)',
        label: base.name || tags.operator || 'Car Share',
        operator: tags.operator || '',
      })
    }
    // Cycle hire
    else if (tags.amenity === 'bicycle_rental') {
      results.cycle.push({
        ...base, type: 'cycle', icon: '🚲', color: 'var(--cycle)',
        label: base.name || tags.operator || 'Cycle Hire',
        network: tags.network || tags.operator || '',
        capacity: tags.capacity || null,
      })
    }
    // Ferry
    else if (tags.amenity === 'ferry_terminal') {
      results.ferry.push({
        ...base, type: 'ferry', icon: '⛴️', color: 'var(--ferry)',
        label: base.name || 'Ferry Terminal',
        operator: tags.operator || '',
        departures: [],
      })
    }
    // Coach
    else if (tags.amenity === 'coach_stop' ||
             (tags.highway === 'bus_stop' && /national express|megabus|flixbus/i.test(tags.operator || tags.network || ''))) {
      results.coach.push({
        ...base, type: 'coach', icon: '🚌', color: 'var(--coach)',
        label: base.name || 'Coach Stop',
        operator: tags.operator || tags.network || '',
        departures: [],
      })
    }
    // Airport
    else if (tags.aeroway === 'aerodrome') {
      results.air.push({
        ...base, type: 'airport', icon: '✈️', color: 'var(--air)',
        label: base.name || 'Airfield',
        iata: tags.iata || '',
      })
    }
    // Helipad
    else if (tags.aeroway === 'helipad') {
      results.air.push({
        ...base, type: 'helipad', icon: '🚁', color: 'var(--air)',
        label: base.name || 'Helipad',
      })
    }
    // Scooter (e-scooter docks)
    else if (tags.amenity === 'kick-scooter_rental' || /lime|tier|voi|spin|bird/i.test(tags.operator || tags.network || '')) {
      results.scooter.push({
        ...base, type: 'scooter', icon: '🛴', color: 'var(--scooter)',
        label: base.name || tags.operator || 'E-Scooter',
        operator: tags.operator || '',
      })
    }
  })

  // Sort each by distance, cap counts
  Object.keys(results).forEach(k => {
    results[k].sort((a, b) => a.dist - b.dist)
  })

  // Dedup bus stops by proximity (within 30m = same stop)
  results.bus = dedupByProximity(results.bus, 30).slice(0, 10)

  return results
}

function dedupByProximity(items, thresholdM) {
  const kept = []
  items.forEach(item => {
    const tooClose = kept.some(k => haversine(k.lat, k.lon, item.lat, item.lon) < thresholdM)
    if (!tooClose) kept.push(item)
  })
  return kept
}

function emptyResults() {
  return { bus: [], train: [], tram: [], metro: [], taxi: [], car: [], cycle: [], ferry: [], coach: [], air: [], scooter: [] }
}

// ── Get Me Home route intelligence ────────────

export async function computeHomeRoutes(from, to, scanResults) {
  const routes = []

  // Walking routes to each transport node + onward journey
  console.log("Computing routes from", from, "to", to); const [walkR, driveR, cycleR, transitR] = await Promise.allSettled([
    fetchOSRM('walking', from, to),
    fetchOSRM('driving', from, to),
    fetchOSRM('cycling', from, to),
    fetchTransitRoute(from, to),
  ])

  if (walkR.status === 'fulfilled' && walkR.value) {
    routes.push({
      id: 'walk', mode: 'walk', icon: '🚶', color: 'var(--walk)',
      label: 'Walk entire route',
      duration: walkR.value.distance / 83 * 60,
      distance: walkR.value.distance,
      geometry: walkR.value.geometry,
      legs: [{ icon: '🚶', color: 'var(--walk)', label: 'Walk', duration: walkR.value.duration }],
      summary: `Walk ${fmtDuration(walkR.value.distance / 83 * 60)} · ${fmtDist(walkR.value.distance)}`,
      duration: walkR.value.distance / 83 * 60,
      costEstimate: 'Free',
    })
  }

  if (driveR.status === 'fulfilled' && driveR.value) {
    const cost = taxiCost(driveR.value.distance)
    routes.push({
      id: 'drive', mode: 'drive', icon: '🚗', color: 'var(--car)',
      label: 'Drive / Car',
      duration: driveR.value.duration,
      distance: driveR.value.distance,
      geometry: driveR.value.geometry,
      legs: [{ icon: '🚗', color: 'var(--car)', label: 'Drive', duration: driveR.value.duration }],
      summary: `Drive ${fmtDuration(driveR.value.duration)} · ${fmtDist(driveR.value.distance)}`,
      costEstimate: 'Own vehicle',
    })
    routes.push({
      id: 'taxi', mode: 'taxi', icon: '🚕', color: 'var(--taxi)',
      label: 'Taxi / Ride-hail',
      duration: driveR.value.duration * 1.15,
      distance: driveR.value.distance,
      geometry: driveR.value.geometry,
      legs: [{ icon: '🚕', color: 'var(--taxi)', label: 'Taxi', duration: driveR.value.duration }],
      summary: `Taxi ${fmtDuration(driveR.value.duration)} · est. ${cost}`,
      costEstimate: cost,
    })
  }

  if (cycleR.status === 'fulfilled' && cycleR.value) {
    routes.push({
      id: 'cycle', mode: 'cycle', icon: '🚴', color: 'var(--cycle)',
      label: 'Cycling',
      duration: cycleR.value.distance / 250 * 60,
      distance: cycleR.value.distance,
      geometry: cycleR.value.geometry,
      legs: [{ icon: '🚴', color: 'var(--cycle)', label: 'Cycle', duration: cycleR.value.duration }],
      summary: `Cycle ${fmtDuration(cycleR.value.distance / 250 * 60)} · ${fmtDist(cycleR.value.distance)}`,
      duration: cycleR.value.distance / 250 * 60,
      costEstimate: 'Free / hire cost',
    })
  }

  // Transit — enrich with live Darwin data for rail legs
  const transitData = transitR.status === 'fulfilled' ? transitR.value : null
  const rawItineraries = transitData?.itineraries || transitData?.plan?.itineraries || []

  // Enrich rail legs with live National Rail Darwin data (platform, delays, cancellations)
  let itineraries = rawItineraries
  if (rawItineraries.length) {
    try {
      itineraries = await enrichAllItineraries(rawItineraries)
      console.log('[Darwin] Enriched', itineraries.length, 'itineraries with live train data')
    } catch (err) {
      console.warn('[Darwin] Enrichment failed, using raw data:', err.message)
      itineraries = rawItineraries
    }
  }

  if (itineraries.length) {
    const selected=itineraries.slice(0,12)
    for(const itin of itineraries.filter(j=>j.accessStation)){if(!selected.some(j=>j.accessStation===itin.accessStation&&j.accessMode===itin.accessMode))selected.push(itin)}
    selected.forEach((itin, idx) => {
      const legs = (itin.legs || []).map(l => ({
        icon: modeIcon(l.mode), color: modeColor(l.mode),
        label: l.mode==='TAXI'?'Taxi to station (estimate)': /RAIL|TRAIN|LONG_DISTANCE/.test(l.mode||'') ? 'Train'+(l.liveStatus?.operator?' · '+l.liveStatus.operator:'') : l.route?.shortName
          ? `${l.mode === 'WALK' ? 'Walk' : l.route.shortName}${l.headsign ? ' → ' + l.headsign : ''}`
          : l.mode === 'WALK' ? 'Walk' : l.mode,
        duration: (new Date(l.endTime)-new Date(l.startTime))/1000,
        from: l.from?.name==='START'?from.name:l.from?.name, to: l.to?.name==='END'?to.name:l.to?.name,
        arriveTime: l.endTime ? new Date(l.endTime).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}) : null,
        departTime: l.startTime ? new Date(l.startTime).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : null,
        // Live Darwin data (if enriched)
        liveStatus: l.liveStatus || null,
      }))
      routes.push({
        id: `transit_${idx}`,
        mode: 'transit', icon: (itin.legs||[]).some(l=>/RAIL|TRAIN|LONG_DISTANCE/.test(l.mode))?'🚆':'🚌', color: (itin.legs||[]).some(l=>/RAIL|TRAIN|LONG_DISTANCE/.test(l.mode))?'var(--train)':'var(--bus)',
        label: (itin.legs||[]).some(l=>/RAIL|TRAIN|LONG_DISTANCE/.test(l.mode))?'Rail journey':'Public transport',
        duration: Math.max(0,(new Date(itin.legs.at(-1).endTime).getTime()-Date.now())/1000),
        accessStation: itin.accessStation, accessMode: itin.accessMode,
        arriveTime: legs.at(-1)?.arriveTime,
        distance: itin.walkDistance || 0,
        geometry: null, legs,
        summary: itin.accessStation ? (itin.accessMode==='TAXI'?'Taxi (estimated)':'Walk (estimated)')+' to '+itin.accessStation+' · then train' : legs.filter(l=>l.icon!=='🚶').map(l=>l.from+' → '+l.to).join(' · ') || 'Walking journey',
        transfers: itin.transfers || 0,
        costEstimate: 'Fare applies',
        departTime: legs[0]?.departTime,
        // Overall live confidence for the itinerary
        liveConfidence: itin.liveConfidence || null,
        liveMessage: itin.liveMessage || null,
      })
    })
  }
  if (!itineraries.length) {
    routes.push({
      id: 'transit', mode: 'transit', icon: '🚌', color: 'var(--bus)',
      label: 'Public Transit', unavailable: true,
      duration: Infinity, summary: transitData?.routingError?'Routing service unavailable':'No journeys returned by provider',
      legs: [], costEstimate: '—',
    })
  }

  routes.sort((a, b) => {
    if (a.unavailable) return 1
    if (b.unavailable) return -1
    const rank=r=>r.mode==='transit'&&r.liveConfidence!=='disrupted'?0:r.mode==='walk'&&r.distance<=5000?1:r.mode==='taxi'?2:r.mode==='cycle'?3:r.mode==='drive'?4:5
    return rank(a)-rank(b)||a.duration-b.duration
  })

  const first=routes.find(r=>r.mode==='transit'&&!r.unavailable&&r.liveConfidence!=='disrupted')
  if(first)first.fastest=true
  return routes
}

async function fetchOSRM(profile, from, to) {
  const r = await fetch(`${OSRM}/route/v1/${profile}/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`)
  const d = await r.json()
  if (d.code !== 'Ok') throw new Error('No route')
  return d.routes[0]
}

// ── Helpers ────────────────────────────────────

export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}

export function fmtDuration(s) {
  if (!s || s === Infinity) return '—'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m/60)}h ${m%60 ? m%60+'m' : ''}`
}

export function fmtDist(m) {
  if (!m) return '—'
  return m < 1000 ? `${Math.round(m)}m` : `${(m/1000).toFixed(1)}km`
}

export function fmtWalk(m) {
  const mins = Math.max(1, Math.round(m / 80)) // ~80m/min walking
  if (mins < 2) return 'Here'
  if (mins < 60) return `${mins} min walk`
  const h = Math.floor(mins / 60)
  const rm = mins % 60
  return rm > 0 ? `${h}h ${rm}m walk` : `${h}h walk`
}

export function taxiCost(meters) {
  const miles = meters / 1609.34
  const lo = Math.max(4, Math.floor((2.8 + miles * 2.2) * 0.85))
  const hi = Math.ceil((2.8 + miles * 2.2) * 1.35)
  return `£${lo}–${hi}`
}

export function buildShareUrl(from, to) {
  const p = new URLSearchParams()
  if (from) { p.set('flat', from.lat.toFixed(6)); p.set('flon', from.lon.toFixed(6)); p.set('fname', from.name) }
  if (to)   { p.set('tlat', to.lat.toFixed(6));   p.set('tlon', to.lon.toFixed(6));   p.set('tname', to.name) }
  return `${location.origin}${location.pathname}?${p}`
}

export function parseUrlParams() {
  const p = new URLSearchParams(location.search)
  const from = p.get('flat') ? { lat: +p.get('flat'), lon: +p.get('flon'), name: p.get('fname') || '' } : null
  const to   = p.get('tlat') ? { lat: +p.get('tlat'), lon: +p.get('tlon'), name: p.get('tname') || '' } : null
  return { from, to }
}

function modeIcon(mode) {
  if(mode==='TAXI')return '🚕'
  if(/RAIL|TRAIN|LONG_DISTANCE/.test(mode||''))return '🚆'
  return { WALK:'🚶', BUS:'🚌', RAIL:'🚆', SUBWAY:'🚇', TRAM:'🚋', FERRY:'⛴️', BICYCLE:'🚴' }[mode?.toUpperCase()] || '🚌'
}
function modeColor(mode) {
  if(mode==='TAXI')return 'var(--taxi)'
  if(/RAIL|TRAIN|LONG_DISTANCE/.test(mode||''))return 'var(--train)'
  return { WALK:'var(--walk)', BUS:'var(--bus)', RAIL:'var(--train)', SUBWAY:'var(--cyan)', TRAM:'var(--coach)', FERRY:'var(--ferry)' }[mode?.toUpperCase()] || 'var(--bus)'
}

// ── BODS Live Bus Scanning ───────────────────────
// Enriches bus stops with live vehicle positions from BODS SIRI-VM

export async function scanLiveBuses(lat, lon, busStops) {
  try {
    const enriched = await matchBusesToStops(busStops || [], lat, lon)
    return enriched
  } catch (err) {
    console.warn('[BODS] Live bus scan failed:', err.message)
    return busStops || []
  }
}

export async function getLiveBusPositions(lat, lon, radiusKm = 2) {
  try {
    return await fetchLiveBuses(lat, lon, radiusKm)
  } catch (err) {
    console.warn('[BODS] Live bus positions failed:', err.message)
    return []
  }
}
