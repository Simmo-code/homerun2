// App.jsx v2 — HOMERUN Scan-First Architecture
// Updated: BODS live bus positions wired in
import { useState, useEffect, useRef, useCallback } from 'react'
import TopBar        from './components/TopBar'
import LandButton    from './components/LandButton'
import BottomPanel   from './components/BottomPanel'
import DepartureBoard from './components/DepartureBoard'
import GetMeHome from './components/GetMeHome'
import { ToastStack, SharePanel } from './components/Overlays'
import { useMap }    from './hooks/useMap'
import { useLiveBuses } from './hooks/useLiveBuses'
import { useToast }  from './hooks/useToast'
import {
  reverseGeocode, geocodeSearch, deepScan, scanLocalTaxis,
  walkingRoute, computeHomeRoutes, parseUrlParams,
  fmtDist, fmtWalk, haversine,
  getLiveBusPositions, scanLiveBuses,
} from './utils/api'

const EMPTY_SCAN = { bus:[], train:[], tram:[], metro:[], taxi:[], car:[], cycle:[], ferry:[], coach:[], air:[], scooter:[] }

export default function App() {
  const mapRef = useRef(null)

  const [from,              setFrom]             = useState(null)
  const [to,                setTo]               = useState(null)
  const [scanState,         setScanState]        = useState('idle')
  const [noDataStops,       setNoDataStops]      = useState(new Set())
  const scanningRef = useRef(false)
  const [scanResults,       setScanResults]      = useState(EMPTY_SCAN)
  const [localTaxis,        setLocalTaxis]       = useState([])
  const [selectedItem,      setSelectedItem]     = useState(null)
  const [selectedWalk,      setSelectedWalk]     = useState(null)
  const [homeRoutes,        setHomeRoutes]       = useState([])
  const [activeRouteIdx,    setActiveRouteIdx]   = useState(0)
  const [homeRoutesLoading, setHomeRoutesLoading]= useState(false)
  const [showGetHome, setShowGetHome] = useState(false)
  const [getHomeFrom, setGetHomeFrom] = useState(null)
  const [showShare,         setShowShare]        = useState(false)
  const [home,              setHome]             = useState(() => {
    try { return JSON.parse(localStorage.getItem('homerun_home') || 'null') } catch { return null }
  })

  // ── BODS live bus state ───────────────────────
  const [liveBuses,         setLiveBuses]        = useState([])
  const liveBusIntervalRef = useRef(null)

  const { toasts, showToast } = useToast()
  const {
    mapRef: leafletMapRef,
    setFromMarker, setToMarker,
    drawScanRings, drawTransportMarkers, drawWalkLines,
    drawLiveBuses, clearLiveBuses, clearBusRoute,
    drawRoutes, flyTo, flyToBounds, fitItems,
    switchTileLayer, setLongPressCallback, greyMarker } = useMap(mapRef)

  const { buses, count: busCount, lastUpdate, status: busStatus } = useLiveBuses(leafletMapRef, from, scanResults)

  // ── Parse URL on load ─────────────────────────
  useEffect(() => {
    const { from: urlFrom, to: urlTo } = parseUrlParams()
    if (urlFrom) handleSetFrom(urlFrom)
    if (urlTo)   setTo(urlTo)
  }, [])

  // ── Load home destination ─────────────────────
  useEffect(() => {
    if (home && !to) setTo(home)
  }, [])

  // ── Sync markers ──────────────────────────────
  useEffect(() => { setFromMarker(from) }, [from])
  useEffect(() => { setToMarker(to) },     [to])

  // ── Redraw routes on active change ────────────
  useEffect(() => { drawRoutes(homeRoutes, activeRouteIdx) }, [homeRoutes, activeRouteIdx])

  // ── BODS live bus fetching + 30s refresh ──────
  const fetchLiveBuses = useCallback(async (lat, lon, busStops) => {
    try {
      const positions = await getLiveBusPositions(lat, lon, 3)
      let busList = positions || []

      // Filter: only keep buses on routes that serve nearby stops
      if (busStops && busStops.length > 0 && busList.length > 0) {
        const localRoutes = new Set()
        busStops.forEach(stop => {
          const refs = stop.routes || stop.ref || ''
          refs.split(/[;,/]/).map(r => r.trim().toUpperCase()).filter(Boolean).forEach(r => localRoutes.add(r))
        })
        if (localRoutes.size > 0) {
          const filtered = busList.filter(bus => {
            const line = (bus.line || '').toUpperCase().trim()
            return localRoutes.has(line)
          })
          console.log(`[BODS] Filtered ${busList.length} buses → ${filtered.length} on local routes [${[...localRoutes].join(', ')}]`)
          busList = filtered
        }
      }

      setLiveBuses(busList)
      drawLiveBuses(busList)

      // Enrich with stop-matched data
      if (busStops && busStops.length > 0) {
        try {
          const matched = await scanLiveBuses(lat, lon, busStops)
          if (matched && matched.length > 0) {
            setLiveBuses(prev => {
              const posMap = new Map((prev || []).map(b => [b.vehicleRef || `${b.lat}-${b.lon}`, b]))
              matched.forEach(b => {
                const key = b.vehicleRef || `${b.lat}-${b.lon}`
                posMap.set(key, { ...posMap.get(key), ...b })
              })
              const merged = Array.from(posMap.values())
              drawLiveBuses(merged)
              return merged
            })
          }
        } catch (e) {
          console.warn('scanLiveBuses enrichment failed:', e)
        }
      }
    } catch (e) {
      console.warn('getLiveBusPositions failed:', e)
    }
  }, [drawLiveBuses])

  const startLiveBusRefresh = useCallback((lat, lon, busStops) => {
    // Clear any existing interval
    if (liveBusIntervalRef.current) {
      clearInterval(liveBusIntervalRef.current)
      liveBusIntervalRef.current = null
    }

    // Initial fetch
    fetchLiveBuses(lat, lon, busStops)

    // Set up 30-second refresh
    liveBusIntervalRef.current = setInterval(() => {
      fetchLiveBuses(lat, lon, busStops)
    }, 30000)
  }, [fetchLiveBuses])

  // Clean up interval on unmount or reset
  useEffect(() => {
    return () => {
      if (liveBusIntervalRef.current) {
        clearInterval(liveBusIntervalRef.current)
      }
    }
  }, [])

  // ── Full scan sequence ────────────────────────
  const handleSetFrom = useCallback(async (loc) => {
    if (scanningRef.current) return
    scanningRef.current = true
    setFrom(loc)
    setFromMarker(loc)
    flyTo(loc.lat, loc.lon, 14)
    drawScanRings(loc.lat, loc.lon)
    setScanState('scanning')
    setScanResults(EMPTY_SCAN)
    setLocalTaxis([])
    setLiveBuses([])
    // Clear live bus markers + route + interval on new scan
    clearLiveBuses()
    clearBusRoute()
    if (liveBusIntervalRef.current) {
      clearInterval(liveBusIntervalRef.current)
      liveBusIntervalRef.current = null
    }
    showToast('📡 Scanning all transport networks…')
    try {
      const [scan, taxis] = await Promise.all([
        deepScan(loc.lat, loc.lon),
        scanLocalTaxis(loc.lat, loc.lon),
      ])
      setScanResults(scan)
      setLocalTaxis(taxis)
      setScanState('done')
      drawTransportMarkers(scan, handleMarkerClick)
      const walkTargets = [scan.bus[0], scan.train[0], scan.tram[0]].filter(Boolean)
      const walkLines = await Promise.all(
        walkTargets.map(async (t) => {
          const w = await walkingRoute(loc.lat, loc.lon, t.lat, t.lon)
          const colorMap = { bus: '#f59e0b', train: '#00d4ff', tram: '#ec4899' }
          return w ? { geometry: w.geometry, color: colorMap[t.type] || '#fff' } : null
        })
      )
      drawWalkLines(walkLines.filter(Boolean))
      const allItems = Object.values(scan).flat().slice(0, 12)
      if (allItems.length > 0) fitItems([{ lat: loc.lat, lon: loc.lon }, ...allItems])
      const total = Object.values(scan).flat().length + taxis.length
      if (scan.scanWarnings?.length) {
        showToast(`⚠️ Found ${total} options; unavailable: ${scan.scanWarnings.join(', ')}. Retry scan.`, 'warn')
      } else if (!total) {
        showToast('No nearby transport found in the searched area', 'warn')
      } else {
        showToast(`Found ${scan.bus.length} bus stops, ${scan.train.length} rail locations (${total} total)`, 'success')
      }

      // ── Start BODS live bus fetch + auto-refresh ──
      startLiveBusRefresh(loc.lat, loc.lon, scan.bus || [])

    } catch {
      setScanState('done')
      showToast('⚠️ Transport scan failed — check connection and retry', 'warn')
    }
    scanningRef.current = false
  }, [drawScanRings, drawTransportMarkers, drawWalkLines, fitItems, flyTo, showToast, startLiveBusRefresh, clearLiveBuses, clearBusRoute])

  // ── GPS landing ───────────────────────────────
  const handleLanded = useCallback(() => {
    if (!navigator.geolocation) { showToast('❌ GPS not available', 'error'); return }
    showToast('📡 Acquiring GPS…')
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude: lat, longitude: lon } = pos.coords
        try {
          const data = await reverseGeocode(lat, lon)
          const parts = data.display_name?.split(',').map(s => s.trim()) || []
          const postcode = parts.find(p => /^[A-Z]{1,2}\d/.test(p)) || ''
          const short = parts.slice(0, 3).join(', ')
          const name = postcode ? `${short}, ${postcode}` : short || `${lat.toFixed(5)}, ${lon.toFixed(5)}`
          await handleSetFrom({ lat, lon, name })
        } catch {
          await handleSetFrom({ lat, lon, name: `${lat.toFixed(5)}, ${lon.toFixed(5)}` })
        }
      },
      (err) => {
        const msgs = { 1: '❌ GPS permission denied', 2: '❌ Location unavailable', 3: '❌ GPS timed out' }
        showToast(msgs[err.code] || '❌ GPS error', 'error')
      },
      { enableHighAccuracy: true, timeout: 14000, maximumAge: 0 }
    )
  }, [handleSetFrom, showToast])

  // ── Long press to set landing location - retry until map ready
  useEffect(() => {
    const apply = () => {
      setLongPressCallback((lat, lon) => {
        handleSetFrom({ lat, lon, name: lat.toFixed(4) + ', ' + lon.toFixed(4) })
        reverseGeocode(lat, lon).then(data => {
          if (data?.display_name) {
            const parts = data.display_name.split(',').map(s => s.trim())
            const postcode = parts.find(p => /^[A-Z]{1,2}\d/.test(p)) || ''
            const short = parts.slice(0, 3).join(', ')
            const name = postcode ? `${short}, ${postcode}` : short
            handleSetFrom({ lat, lon, name })
          }
        }).catch(() => {})
      })
    }
    apply()
    const t = setTimeout(apply, 2000)
    return () => clearTimeout(t)
  }, [setLongPressCallback, handleSetFrom])


  // ── Long press on map to set location ────────
  useEffect(() => {
    const map = leafletMapRef?.current
    if (!map) return
    let pressTimer = null
    const onDown = (e) => {
      pressTimer = setTimeout(async () => {
        const { lat, lng } = e.latlng
        showToast('📍 Setting landing location…')
        try {
          const data = await reverseGeocode(lat, lng)
          const parts = data.display_name?.split(',').map(s => s.trim()) || []
          const postcode = parts.find(p => /^[A-Z]{1,2}\d/.test(p)) || ''
          const short = parts.slice(0, 3).join(', ')
          const name = postcode ? `${short}, ${postcode}` : short || `${lat.toFixed(5)}, ${lng.toFixed(5)}`
          await handleSetFrom({ lat, lon: lng, name })
        } catch {
          await handleSetFrom({ lat, lon: lng, name: `${lat.toFixed(5)}, ${lng.toFixed(5)}` })
        }
      }, 600)
    }
    const onUp = () => clearTimeout(pressTimer)
    map.on('mousedown', onDown)
    map.on('touchstart', onDown)
    map.on('mouseup mousemove touchend', onUp)
    return () => {
      map.off('mousedown', onDown)
      map.off('touchstart', onDown)
      map.off('mouseup mousemove touchend', onUp)
    }
  }, [leafletMapRef?.current, handleSetFrom, showToast])

  // ── Marker tapped ─────────────────────────────
  const handleMarkerClick = useCallback(async (item) => {
    setSelectedItem(item)
    if (from && item.lat && item.lon) {
      const walk = await walkingRoute(from.lat, from.lon, item.lat, item.lon)
      setSelectedWalk(walk)
    }
    flyTo(item.lat, item.lon, 16)
  }, [from, flyTo])

  // ── Compute home routes ───────────────────────
  const handleComputeHome = useCallback(async () => {
    if (!from || !to) return
    setHomeRoutesLoading(true)
    setHomeRoutes([])
    showToast('🔍 Computing best routes home…')
    try {
      const routes = await computeHomeRoutes(from, to, scanResults)
      setHomeRoutes(routes)
      setActiveRouteIdx(0)
      drawRoutes(routes, 0)
      flyToBounds(from, to)
      showToast(`✅ ${routes.filter(r=>!r.unavailable).length} routes found`, 'success')
    } catch {
      showToast('⚠️ Route calculation failed', 'error')
    }
    setHomeRoutesLoading(false)
  }, [from, to, scanResults, drawRoutes, flyToBounds, showToast])

  // ── Reset everything ──────────────────────────
  const handleLayerChange = (url) => {
    const map = leafletMapRef.current
    const toRemove = []
    map.eachLayer(l => { if (l._url) toRemove.push(l) })
    toRemove.forEach(l => map.removeLayer(l))
    L.tileLayer(url, { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(map)
  }

  const handleRetryScan = useCallback(async () => {
    if (!from) return
    setScanState('scanning')
    setScanResults(EMPTY_SCAN)
    setLocalTaxis([])
    try {
      const [scan, taxis] = await Promise.all([
        deepScan(from.lat, from.lon),
        scanLocalTaxis(from.lat, from.lon),
      ])
      setScanResults(scan)
      setLocalTaxis(taxis)
      drawTransportMarkers(scan, handleMarkerClick)
      // Restart live bus refresh with new scan data
      startLiveBusRefresh(from.lat, from.lon, scan.bus || [])
    } catch {}
    setScanState('done')
  }, [from, drawTransportMarkers, handleMarkerClick, startLiveBusRefresh])

  const handleReset = useCallback(() => {
    setFrom(null)
    setTo(null)
    setScanState('idle')
    setScanResults(EMPTY_SCAN)
    setLocalTaxis([])
    setHomeRoutes([])
    setActiveRouteIdx(0)
    setSelectedItem(null)
    setSelectedWalk(null)
    setFromMarker(null)
    setToMarker(null)
    drawRoutes([], 0)
    // Clear live buses on reset
    setLiveBuses([])
    clearLiveBuses()
    clearBusRoute()
    if (liveBusIntervalRef.current) {
      clearInterval(liveBusIntervalRef.current)
      liveBusIntervalRef.current = null
    }
    showToast('↺ Reset — ready for new search')
  }, [drawRoutes, setFromMarker, setToMarker, showToast, clearLiveBuses, clearBusRoute])

  // ── Save home ─────────────────────────────────
  const handleSaveHome = useCallback(() => {
    if (!to) return
    localStorage.setItem('homerun_home', JSON.stringify(to))
    setHome(to)
    showToast('🏠 Home saved', 'success')
  }, [to, showToast])

  // ── Keyboard ──────────────────────────────────
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') { setSelectedItem(null); setShowShare(false) } }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  return (
    <div style={{ width:'100%', height:'100%', position:'relative', overflow:'hidden' }}>

      {/* Map */}
      <div ref={mapRef} style={{
        position: 'fixed', top: 0, left: 0, right: 0,
        bottom: '60px', zIndex: 1,
      }}/>

      {/* Topbar */}
      <TopBar
        from={from}
        scanState={scanState}
        onShare={() => setShowShare(true)}
        onReset={handleReset}
        onRetry={handleRetryScan}
        mapRef={leafletMapRef}
      />

      {/* Land button */}
      <LandButton
        onLand={handleLanded}
        onManualLocation={handleSetFrom}
        hasLocation={!!from}
        scanning={scanState === 'scanning'}
      />

      {/* Bottom panel — now receives liveBuses */}
      <BottomPanel
        noDataStops={noDataStops}
        from={from}
        scanResults={scanResults}
        localTaxis={localTaxis}
        scanState={scanState}
        homeRoutes={homeRoutes}
        activeRouteIdx={activeRouteIdx}
        onRouteSelect={(i) => { setActiveRouteIdx(i); drawRoutes(homeRoutes, i) }}
        to={to}
        onToChange={setTo}
        onToClear={() => { setTo(null); setHomeRoutes([]) }}
        onComputeHome={handleComputeHome}
        onMarkerClick={handleMarkerClick}
        onGetMeHome={(item) => { setGetHomeFrom(item ? { lat: item.lat, lon: item.lon, name: item.label } : null); setShowGetHome(true) }}
        geocodeSearch={geocodeSearch}
        homeRoutesLoading={homeRoutesLoading}
        liveBuses={liveBuses}
      />

      {/* Departure board */}
      {selectedItem && (
        <DepartureBoard
          item={selectedItem}
          walkInfo={selectedWalk}
          onClose={() => { setSelectedItem(null); setSelectedWalk(null) }}
          onGetMeHome={(item) => {
          setGetHomeFrom(item ? { lat: item.lat, lon: item.lon, name: item.label } : null)
            setSelectedItem(null)
            setShowGetHome(true)
            if (!to) showToast('Enter your destination above to find routes home')
          }}
        />
      )}

      {showGetHome && from && to && (
        <GetMeHome from={getHomeFrom || from} to={to} onClose={() => { setShowGetHome(false); setGetHomeFrom(null) }}/>
      )}

      {/* Share panel */}
      {showShare && (
        <SharePanel from={from} to={to} onClose={() => setShowShare(false)} showToast={showToast}/>
      )}

      <ToastStack toasts={toasts}/>

      <style>{`
        .leaflet-control-zoom { margin-bottom: 100px !important; margin-right: 16px !important; } .leaflet-right { right: 0 !important; }
        .leaflet-control-attribution { margin-bottom: 4px !important; position: fixed !important; bottom: 0 !important; right: 0 !important; }
        .live-bus-icon { background: none !important; border: none !important; }
        @keyframes live-bus-pulse {
          0%, 100% { box-shadow: 0 2px 8px rgba(245,158,11,0.5); }
          50% { box-shadow: 0 2px 16px rgba(245,158,11,0.8); }
        }
      `}</style>
    </div>
  )
}
