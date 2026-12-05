// GetMeHome.jsx — Smart journey optimiser
// Uses Transitous with datetime parameter for real UK transit routing
// With live Darwin train verification for rail legs

import { useState, useCallback, useEffect } from 'react'
import { fmtDist, fmtDuration, geocodeSearch } from '../utils/api'
import { searchJourneys, nearbyRailStations } from '../utils/journeySearch.js'
import { enrichAllItineraries } from '../utils/darwinLive.js'

const TRANSITOUS = 'https://api.transitous.org/api/v1/plan'

// Haversine distance in metres
function haversineDist(lat1, lon1, lat2, lon2) {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}

const MODE_STYLE = {
  TAXI: {icon:'🚕',color:'#f59e0b',label:'Taxi (estimated)'},
  WALK:          { icon: '🚶', color: '#4ade80', label: 'Walk' },
  BUS:           { icon: '🚌', color: '#f59e0b', label: 'Bus' },
  RAIL:          { icon: '🚆', color: '#00d4ff', label: 'Train' },
  NIGHT_RAIL: { icon: '🚆', color: '#00d4ff', label: 'Sleeper train' },
  LONG_DISTANCE: { icon: '🚆', color: '#00d4ff', label: 'Long-distance train' },
  HIGHSPEED_RAIL: { icon: '🚆', color: '#00d4ff', label: 'Train' },
  REGIONAL_FAST_RAIL: { icon: '🚆', color: '#00d4ff', label: 'Train' },
  REGIONAL_RAIL: { icon: '🚆', color: '#00d4ff', label: 'Train' },
  SUBWAY:        { icon: '🚇', color: '#00e5ff', label: 'Tube' },
  TRAM:          { icon: '🚋', color: '#ec4899', label: 'Tram' },
  FERRY:         { icon: '⛴️', color: '#06b6d4', label: 'Ferry' },
  BICYCLE:       { icon: '🚴', color: '#8b5cf6', label: 'Cycle' },
}

function modeStyle(mode) {
  return MODE_STYLE[mode?.toUpperCase()] || { icon: '🚌', color: '#f59e0b', label: mode || 'Transit' }
}

function fmtTime(ms) {
  if (!ms) return '—'
  const d = typeof ms === 'number' ? new Date(ms) : new Date(ms)
  if (isNaN(d)) return '—'
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

function fmtMins(secs) {
  if (!secs || isNaN(secs)) return '—'
  const m = Math.round(secs / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m/60)}h ${m%60 ? m%60+'m' : ''}`
}

// Safely calculate duration in minutes between two timestamps (epoch ms or ISO strings)
function legDurationMins(startTime, endTime) {
  if (!startTime || !endTime) return null
  const s = typeof startTime === 'number' ? startTime : new Date(startTime).getTime()
  const e = typeof endTime === 'number' ? endTime : new Date(endTime).getTime()
  if (isNaN(s) || isNaN(e)) return null
  return Math.round((e - s) / 60000)
}

// Convert any timestamp to epoch ms
function toEpoch(t) {
  if (!t) return null
  if (typeof t === 'number') return t
  const d = new Date(t).getTime()
  return isNaN(d) ? null : d
}

// ── Journey card ────────────────────────────

function arrival(j) { return toEpoch(j.legs?.[j.legs.length-1]?.endTime) || Infinity }
function category(j) { const modes=(j.legs||[]).map(l=>String(l.mode).toUpperCase()); const rail=modes.some(m=>/RAIL|TRAIN|LONG_DISTANCE|SUBURBAN|SUBWAY|TRAM/.test(m)); const bus=modes.includes('BUS'); return rail&&bus?'Mixed':rail?'Train':bus?'Bus':modes.every(m=>m==='WALK')?'Walk':'Other' }
function placeName(place,fallback){const n=place?.name;return !n||/^(START|END)$/i.test(n)?fallback:n}
function serviceName(leg){const mode=String(leg.mode||'').toUpperCase();const s=modeStyle(mode);const operator=leg.liveStatus?.operator||leg.agencyName||leg.route?.agency?.name||leg.agency?.name;const route=leg.routeShortName||leg.route?.shortName;return (mode==='BUS'||mode==='SUBWAY'||mode==='TRAM')?[s.label,route].filter(Boolean).join(' '):[s.label,operator].filter(Boolean).join(' · ')}
function dateTime(value){if(!value)return 'Time unavailable';const d=new Date(value);if(isNaN(d))return 'Time unavailable';return fmtTime(value)+(d.toDateString()!==new Date().toDateString()?' · '+d.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'}):'')}
function JourneyCard({ journey, index, fastest, active, onClick, from, to }) {
  const [expanded, setExpanded] = useState(false)
  const totalMins = Math.max(0, Math.round((arrival(journey)-Date.now())/60000))
  const depart = journey.legs?.[0]?.startTime
  const arrive = journey.legs?.[journey.legs.length-1]?.endTime
  const transitLegs = journey.legs?.filter(l => l.mode !== 'WALK' && l.mode !== 'TAXI') || []
  const walkDist = journey.walkDistance || 0
  const transfers = Math.max(0, transitLegs.length - 1)

  const firstTransit=journey.legs?.find(l=>/RAIL|TRAIN|LONG_DISTANCE|BUS|SUBWAY|TRAM/.test(l.mode||''))
  const firstTransitTime=toEpoch(firstTransit?.startTime)
  const firstWalk=journey.legs?.[0]?.mode==='WALK'?journey.legs[0].distance||0:0
  const accessMins=Math.ceil(firstWalk/80)+5
  const tight=firstTransitTime!=null && firstTransitTime-Date.now()<accessMins*60000
  const urgency = depart ? Math.round((toEpoch(depart) - Date.now()) / 60000) : null

  return (
    <div
      onClick={() => { onClick(); setExpanded(e => !e) }}
      style={{
        background: active ? 'rgba(0,212,255,0.06)' : 'var(--surface-1)',
        border: `1px solid ${active ? 'rgba(0,212,255,0.3)' : 'var(--border-subtle)'}`,
        borderRadius: '10px', cursor: 'pointer', marginBottom: '8px',
        overflow: 'hidden', transition: 'all 0.15s',
      }}
    >
      {/* Card header */}
      <div style={{ padding: '12px 14px' }}>
        <div style={{fontSize:17,fontWeight:800,marginBottom:8}}>{journey.accessStation?(journey.accessMode==='TAXI'?'Taxi to ':'Walk to ')+journey.accessStation+' · train':category(journey)}{journey.viaName?' via '+journey.viaName:''}{walkDist>0 && category(journey)!=='Walk'?' + walking':''}</div>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '6px' }}>
          <div>
            <div style={{
              fontFamily: 'var(--font-mono)', fontSize: '26px', fontWeight: 700,
              color: active ? 'var(--cyan)' : 'var(--text-primary)', lineHeight: 1,
              marginBottom: '4px',
            }}>
              {Number.isFinite(totalMins) ? fmtMins(totalMins*60) : fmtMins(journey.duration)}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
              Total from now, including waiting
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
            {fastest && (
              <span style={{
                padding: '3px 8px', borderRadius: '5px', fontSize: '12px', fontWeight: 700, letterSpacing: '1px',
                background: 'rgba(0,230,118,0.12)', color: 'var(--live)',
                border: '1px solid rgba(0,230,118,0.25)',
              }}>EARLIEST ARRIVAL</span>
            )}
            {urgency !== null && urgency >= 0 && urgency <= 30 && (
              <span style={{
                padding: '3px 8px', borderRadius: '5px', fontSize: '12px', fontWeight: 700,
                background: urgency <= 5 ? 'rgba(239,68,68,0.15)' : 'rgba(251,191,36,0.12)',
                color: urgency <= 5 ? '#ef4444' : 'var(--amber)',
                border: `1px solid ${urgency <= 5 ? 'rgba(239,68,68,0.3)' : 'rgba(251,191,36,0.25)'}`,
              }}>
                {urgency <= 0 ? 'LEAVE NOW' : `${urgency} min`}
              </span>
            )}
          </div>
        </div>

        {journey.accessEstimated&&<div style={{fontSize:13,color:'#fbbf24',margin:'6px 0'}}>Station access time estimated; {journey.accessMode==='TAXI'?'taxi availability and pickup time not confirmed.':'check walking directions.'}</div>}
        {tight&&<div style={{padding:8,marginBottom:8,borderRadius:6,color:'#fbbf24',background:'#fbbf2415',fontSize:13}}>Tight departure — check walking time and boarding requirements before travelling.</div>}
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,padding:'12px 0',borderBottom:'1px solid var(--border-subtle)'}}>
          <div><div style={{fontSize:12,color:'var(--text-secondary)'}}>LEAVE STARTING POINT</div><div style={{fontSize:21,fontWeight:800,color:'var(--cyan)'}}>{dateTime(depart)}</div><div style={{fontSize:14,overflowWrap:'anywhere'}}>{from?.name||'Starting point'}</div></div>
          <div><div style={{fontSize:12,color:'var(--text-secondary)'}}>ARRIVE AT DESTINATION</div><div style={{fontSize:21,fontWeight:800,color:'var(--amber)'}}>{dateTime(arrive)}</div><div style={{fontSize:14,overflowWrap:'anywhere'}}>{to?.name||'Destination'}</div></div>
        </div>
        {transitLegs.length>0&&<div style={{margin:'12px 0'}}>
          <div style={{fontSize:12,color:'var(--cyan)',fontWeight:700,marginBottom:6}}>YOUR TRANSPORT CONNECTIONS</div>
          {transitLegs.map((leg,i)=><div key={i} style={{display:'flex',gap:9,padding:'9px 0',borderBottom:'1px solid var(--border-subtle)'}}>
            <span style={{fontSize:20}}>{modeStyle(leg.mode).icon}</span>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:12,color:'var(--text-secondary)'}}>{i===0?'First service':'Change '+i} · {serviceName(leg)}</div>
              <div style={{fontSize:16,fontWeight:700,overflowWrap:'anywhere'}}><span style={{color:'var(--cyan)'}}>{dateTime(leg.startTime)}</span> {placeName(leg.from,'Boarding point')}</div>
              <div style={{fontSize:15,overflowWrap:'anywhere'}}>↓ {dateTime(leg.endTime)} {placeName(leg.to,'Alighting point')}</div>
              {leg.liveStatus?.platform&&<div style={{fontSize:13,color:'var(--cyan)'}}>Platform {leg.liveStatus.platform}</div>}
              {leg.liveStatus?.status==='cancelled'&&<div style={{color:'#ef4444'}}>Cancelled</div>}
            </div>
          </div>)}
        </div>}
        <button onClick={e=>{e.stopPropagation();onClick();setExpanded(v=>!v)}} aria-expanded={expanded} style={{width:'100%',padding:12,background:'#203044',color:'#67e8f9',border:'1px solid var(--border-default)',borderRadius:8,fontSize:15,fontWeight:700,marginBottom:10}}>{expanded?'Hide full instructions ↑':'Show full walking and connection instructions ↓'}</button>

        {/* Stats row */}
        <div style={{ display: 'flex', gap: '12px', fontSize: '12px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
          {walkDist > 0 && <span>🚶 {fmtDist(walkDist)} walk</span>}
          {transitLegs.length>0 && <span>🔄 {transfers===0?'Direct':transfers+' change'+(transfers===1?'':'s')}</span>}
          {transitLegs.length === 0 && <span>👟 Walking only</span>}
        </div>

        {/* Live confidence indicator from Darwin */}
        {journey.liveConfidence && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: '5px',
            marginTop: '6px', padding: '4px 8px', borderRadius: '5px',
            background: journey.liveConfidence === 'confirmed' ? 'rgba(0,230,118,0.08)'
              : journey.liveConfidence === 'delays' ? 'rgba(255,215,0,0.08)'
              : journey.liveConfidence === 'disrupted' ? 'rgba(239,68,68,0.08)'
              : 'rgba(107,114,128,0.08)',
            border: `1px solid ${
              journey.liveConfidence === 'confirmed' ? 'rgba(0,230,118,0.2)'
              : journey.liveConfidence === 'delays' ? 'rgba(255,215,0,0.2)'
              : journey.liveConfidence === 'disrupted' ? 'rgba(239,68,68,0.2)'
              : 'rgba(107,114,128,0.2)'
            }`,
          }}>
            <div style={{
              width: '6px', height: '6px', borderRadius: '50%',
              background: journey.liveConfidence === 'confirmed' ? '#00e676'
                : journey.liveConfidence === 'delays' ? '#ffd700'
                : journey.liveConfidence === 'disrupted' ? '#ef4444'
                : '#6b7280',
              animation: journey.liveConfidence !== 'timetable' ? 'liveDot 1.5s infinite' : 'none',
            }}/>
            <span style={{
              fontFamily: 'var(--font-mono)', fontSize: '9px', fontWeight: 700, letterSpacing: '1px',
              color: journey.liveConfidence === 'confirmed' ? '#00e676'
                : journey.liveConfidence === 'delays' ? '#ffd700'
                : journey.liveConfidence === 'disrupted' ? '#ef4444'
                : '#6b7280',
            }}>
              {journey.liveConfidence === 'confirmed' ? '● LIVE — ALL TRAINS ON TIME'
                : journey.liveConfidence === 'delays' ? '● DELAYS ON THIS ROUTE'
                : journey.liveConfidence === 'disrupted' ? '● DISRUPTED — TRAINS CANCELLED'
                : '● TIMETABLE ONLY'}
            </span>
          </div>
        )}
      </div>

      {/* Expanded step by step */}
      {expanded && (
        <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '0 14px 12px' }}>
          <div style={{ paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '0' }}>
            {journey.legs?.map((leg, i) => {
              const s = modeStyle(leg.mode)
              const isWalk = leg.mode === 'WALK'
              const dist = leg.distance || 0
              // For walk legs, calculate duration from distance (80m/min) since
              // Transitous walk timestamps are often unreliable
              const dur = isWalk && dist > 0
                ? Math.max(1, Math.round(dist / 80))
                : legDurationMins(leg.startTime, leg.endTime)

              return (
                <div key={i} style={{
                  display: 'flex', gap: '10px', padding: '8px 0',
                  borderBottom: i < journey.legs.length-1 ? '1px solid var(--border-faint)' : 'none',
                }}>
                  {/* Icon + line */}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '28px', flexShrink: 0 }}>
                    <div style={{
                      width: '28px', height: '28px', borderRadius: '7px', flexShrink: 0,
                      background: `${s.color}18`, border: `1px solid ${s.color}33`,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px',
                    }}>{s.icon}</div>
                    {i < journey.legs.length-1 && (
                      <div style={{
                        width: '2px', flex: 1, minHeight: '12px',
                        background: isWalk ? `${s.color}30` : `${s.color}60`,
                        marginTop: '2px',
                        borderRadius: '1px',
                      }}/>
                    )}
                  </div>

                  {/* Content */}
                  <div style={{ flex: 1, paddingBottom: '4px' }}>
                    {/* From */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: '16px', fontWeight: 700, lineHeight: 1.3, marginBottom: '2px' }}>
                          {isWalk
                            ? `Walk to ${placeName(leg.to,i===journey.legs.length-1?to?.name||'destination':'next stop')}`
                            : serviceName(leg)
                          }
                        </div>
                        {!isWalk && leg.from?.name && (
                          <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                            Board at: {leg.from.name}
                          </div>
                        )}
                        {!isWalk && leg.to?.name && (
                          <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
                            Get off at: {leg.to.name}
                          </div>
                        )}

                        {/* Operator info */}
                        {!isWalk && (leg.agencyName || leg.liveStatus?.operator) && (
                          <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                            {leg.agencyName || leg.liveStatus?.operator}
                          </div>
                        )}

                        {/* Platform info from Darwin */}
                        {!isWalk && leg.liveStatus?.platform && (
                          <div style={{
                            display: 'inline-flex', alignItems: 'center', gap: '3px',
                            marginTop: '4px', padding: '2px 7px', borderRadius: '4px',
                            background: 'rgba(0,212,255,0.1)', border: '1px solid rgba(0,212,255,0.2)',
                            fontSize: '12px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--cyan)',
                          }}>
                            Platform {leg.liveStatus.platform}
                          </div>
                        )}

                        {/* Live Darwin status for rail legs */}
                        {!isWalk && leg.liveStatus?.confidence === 'live' && (
                          <div style={{
                            display: 'inline-flex', alignItems: 'center', gap: '4px',
                            marginTop: '4px', marginLeft: leg.liveStatus?.platform ? '4px' : '0',
                            padding: '2px 7px', borderRadius: '4px',
                            background: `${leg.liveStatus.color}15`,
                            border: `1px solid ${leg.liveStatus.color}30`,
                            fontSize: '12px', fontFamily: 'var(--font-mono)', fontWeight: 700,
                            color: leg.liveStatus.color,
                          }}>
                            <span>{leg.liveStatus.icon}</span>
                            <span>{leg.liveStatus.message}</span>
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0, marginLeft: '8px' }}>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: s.color, fontWeight: 600 }}>
                          {dateTime(leg.startTime)}
                        </div>
                        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--text-muted)' }}>
                          {dur != null ? `${dur} min` : '—'}{dist > 0 ? ` · ${fmtDist(dist)}` : ''}
                        </div>
                        {/* Show arrival time for transit legs */}
                        {!isWalk && leg.endTime && (
                          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--text-muted)', marginTop: '1px' }}>
                            Arrive {dateTime(leg.endTime)}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Intermediate stops count */}
                    {!isWalk && leg.intermediateStops?.length > 0 && (
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '3px', fontFamily: 'var(--font-mono)' }}>
                        {leg.intermediateStops.length} stop{leg.intermediateStops.length !== 1 ? 's' : ''}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}

            {/* Arrive */}
            <div style={{ display: 'flex', gap: '10px', paddingTop: '6px' }}>
              <div style={{ width: '28px', height: '28px', borderRadius: '7px', background: 'rgba(251,191,36,0.15)', border: '1px solid rgba(251,191,36,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', flexShrink: 0 }}>🏠</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: '13px', fontWeight: 700 }}>Arrive at {to?.name||'destination'}</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--amber)', fontWeight: 600 }}>
                  {fmtTime(arrive)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Main component ────────────────────────────

export default function GetMeHome({ from, to, onClose }) {
  const [journeys,   setJourneys]  = useState([])
  const [loading,    setLoading]   = useState(false)
  const [error,      setError]     = useState(null)
  const [activeIdx,  setActiveIdx] = useState(0)
  const [searched,   setSearched]  = useState(false)
  const [filter,setFilter]=useState('All')
  const [sort,setSort]=useState('arrival')
  const [viaText,setViaText]=useState('')
  const [viaOptions,setViaOptions]=useState([])
  const [via,setVia]=useState(null)
  const [viaError,setViaError]=useState('')
  const [stations,setStations]=useState([])
  const [station,setStation]=useState(null)
  const [stationReports,setStationReports]=useState([])
  const [stationError,setStationError]=useState('')
  useEffect(()=>{let cancelled=false;if(from)nearbyRailStations(from).then(s=>{if(!cancelled)setStations(s)}).catch(e=>{if(!cancelled)setStationError(e.message)});return()=>{cancelled=true}},[from])

  const fetchJourneys = useCallback(async (expandedSearch=false,viaOverride=undefined,stationOverride=undefined) => {
    if (!from || !to) return
    setLoading(true)
    setError(null)
    setJourneys([])
    setStationReports([])
    setSearched(true)

    try {
      const itins=await searchJourneys(from,to,{alternatives:expandedSearch===true,via:viaOverride===undefined?via:viaOverride,station:stationOverride===undefined?station:stationOverride})
      setStationReports(itins.stationDiagnostics||[])
      if(!itins.length)throw Error('No journeys returned. Try a later departure or check National Rail.')

      // Enrich rail legs with live Darwin data (platform, delays, cancellations)
      let enriched = itins
      try {
        enriched = await enrichAllItineraries(itins)
        console.log('[Darwin] Enriched', enriched.length, 'itineraries in GetMeHome')
      } catch (err) {
        console.warn('[Darwin] GetMeHome enrichment failed:', err.message)
        enriched = itins
      }

      // Fix first/last walk leg distances — Transitous often reports only
      // platform-to-road distance, not the real walk from your landing point
      enriched.forEach(itin => {
        if (!itin.legs?.length) return

        // Fix first walk leg: use real distance from landing point to first transit stop
        const firstLeg = itin.legs[0]
        if (firstLeg.mode === 'WALK' && firstLeg.to) {
          const toLat = firstLeg.to.lat
          const toLon = firstLeg.to.lon
          if (toLat && toLon) {
            const realDist = haversineDist(from.lat, from.lon, toLat, toLon)
            // Only override if real distance is significantly more than reported
            if (realDist > (firstLeg.distance || 0) * 1.5 && realDist > 100) {
              firstLeg.distance = Math.round(realDist)
              firstLeg._corrected = true
            }
          }
        }

        // Fix last walk leg: use real distance from last transit stop to destination
        const lastLeg = itin.legs[itin.legs.length - 1]
        if (lastLeg.mode === 'WALK' && lastLeg.from) {
          const fromLat = lastLeg.from.lat
          const fromLon = lastLeg.from.lon
          if (fromLat && fromLon) {
            const realDist = haversineDist(fromLat, fromLon, to.lat, to.lon)
            if (realDist > (lastLeg.distance || 0) * 1.5 && realDist > 100) {
              lastLeg.distance = Math.round(realDist)
              lastLeg._corrected = true
            }
          }
        }

        // Recalculate total walk distance
        itin.walkDistance = itin.legs
          .filter(l => l.mode === 'WALK')
          .reduce((sum, l) => sum + (l.distance || 0), 0)
      })

      // Sort by duration
      enriched.sort((a,b)=>arrival(a)-arrival(b))
      if (enriched[0]) enriched[0].fastest = true

      setJourneys(enriched)
      setActiveIdx(0)
    } catch (err) {
      setError(err.message)
    }

    setLoading(false)
  }, [from, to, via, station])

  // Auto-fetch on mount
  useEffect(() => {
    if (from && to) fetchJourneys()
  }, [])

  const visible=journeys.filter(j=>filter==='All'||category(j)===filter).slice().sort((a,b)=>sort==='walk'?(a.walkDistance||0)-(b.walkDistance||0):sort==='changes'?a.legs.filter(l=>l.mode!=='WALK').length-b.legs.filter(l=>l.mode!=='WALK').length:arrival(a)-arrival(b))
  if (!from || !to) return null

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(3px)' }}
      />

      {/* Panel */}
      <div style={{
        position: 'fixed', zIndex: 1110,
        top: 0, left: '50%', transform: 'translateX(-50%)',
        width: 'min(500px, 100vw)',
        height: '100dvh',
        background: 'var(--surface-0)',
        display: 'flex', flexDirection: 'column',
        boxShadow: '0 8px 40px rgba(0,0,0,0.8)',
        animation: 'fadeUp 0.2s ease',
      }}>

        {/* Header */}
        <div style={{
          padding: '14px 16px', borderBottom: '1px solid var(--border-subtle)',
          display: 'flex', alignItems: 'flex-start', gap: '10px', flexShrink: 0,
          background: 'var(--surface-1)',
        }}>
          <button onClick={onClose} style={{
            width: '32px', height: '32px', borderRadius: '8px', flexShrink: 0,
            background: 'var(--surface-2)', border: '1px solid var(--border-default)',
            color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '18px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>‹</button>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: '16px', fontWeight: 800, marginBottom: '4px' }}>
              🏠 Get Me Home
            </div>
            <div style={{
              fontSize: '13px', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)',
              whiteSpace: 'normal', overflowWrap:'anywhere',
            }}>
              <div style={{fontSize:14,marginBottom:4}}>From: {from.name}</div><div style={{fontSize:14}}>To: {to.name}</div>
            </div>
          </div>

          <button onClick={()=>fetchJourneys()} style={{
            height: '32px', padding: '0 12px', borderRadius: '7px', flexShrink: 0,
            border: '1px solid var(--border-default)', background: 'var(--surface-2)',
            color: 'var(--text-secondary)', cursor: 'pointer',
            fontFamily: 'var(--font-ui)', fontSize: '12px', fontWeight: 600,
            display: 'flex', alignItems: 'center', gap: '5px',
          }}>
            {loading ? <div style={{ width:'12px',height:'12px',border:'2px solid var(--cyan)',borderTopColor:'transparent',borderRadius:'50%',animation:'spin 0.7s linear infinite' }}/> : '↺'}
            {loading ? 'Searching…' : 'Refresh'}
          </button>
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px' }}>

          <div style={{padding:12,background:'var(--surface-1)',borderRadius:10,marginBottom:12}}>
          <label style={{display:'block',fontSize:15,marginBottom:6}}>Departure railway station</label>
          <select disabled={loading} value={station?.id||''} onChange={e=>{const chosen=stations.find(s=>String(s.id)===e.target.value)||null;setStation(chosen);setVia(null);setViaText('');setViaOptions([]);fetchJourneys(false,null,chosen)}} style={{width:'100%',padding:12,marginBottom:12,background:'var(--surface-2)',color:'var(--text-primary)',border:'1px solid var(--border-default)',borderRadius:8,fontSize:15}}><option value=''>Automatically compare stations</option>{stations.map((s,i)=><option key={s.id} value={s.id}>{s.name}{i===0?' (nearest)':''} · {fmtDist(haversineDist(from.lat,from.lon,s.lat,s.lon))}</option>)}</select>
          {stationError&&<p style={{color:'#fbbf24'}}>Station list unavailable: {stationError}</p>}
          {station&&<p style={{fontSize:13,color:'var(--cyan)'}}>Only show journeys boarding at {station.name}. Includes estimated access time.</p>}
          {!station&&<label style={{display:'block',fontSize:14,marginBottom:6}}>Travel via (optional)</label>}
          {!station&&<div style={{display:'flex',gap:6}}><input value={viaText} onChange={e=>{setViaText(e.target.value);setVia(null);setViaOptions([])}} placeholder="e.g. London Euston" style={{flex:1,minWidth:0,padding:10,background:'var(--surface-2)',color:'var(--text-primary)',border:'1px solid var(--border-default)',borderRadius:6}}/><button onClick={async()=>{setViaError('');const options=await geocodeSearch(viaText);setViaOptions(options);if(!options.length)setViaError('No matching locations')}}>Find</button></div>}
          {viaError&&<p>{viaError}</p>}
          {viaOptions.map((p,i)=><button key={i} style={{display:'block',width:'100%',padding:9,textAlign:'left'}} onClick={()=>{setVia(p);setViaText(p.name);setViaOptions([]);fetchJourneys(false,p)}}>{p.name}</button>)}
          {via&&<button onClick={()=>{setVia(null);setViaText('');fetchJourneys(false,null)}}>Clear via: {via.name} ×</button>}
          <button disabled={loading} onClick={()=>fetchJourneys(true)} style={{display:'block',marginTop:10,padding:10,width:'100%',background:'#087b91',color:'white',borderRadius:8,border:0,fontSize:14}}>Search more routes and later trains</button>
          <div style={{display:'flex',gap:14,marginTop:12}}><a href="https://www.nationalrail.co.uk/" target="_blank" rel="noopener noreferrer" style={{color:'var(--cyan)'}}>National Rail ↗</a><a href="https://www.thetrainline.com/" target="_blank" rel="noopener noreferrer" style={{color:'var(--cyan)'}}>Trainline ↗</a></div>
        </div>
          {!loading&&stationReports.length>0&&<details open={!!station} style={{padding:12,marginBottom:12,border:'1px solid var(--border-default)',borderRadius:8}}><summary style={{fontSize:15,fontWeight:700}}>Railway station search results</summary>{stationReports.map((r,i)=><div key={i} style={{padding:'8px 0',borderBottom:'1px solid var(--border-subtle)',fontSize:13}}><strong>{r.station} {r.mode?'· '+r.mode:''}</strong><div>{r.status}</div>{r.returned!=null&&<div style={{color:'var(--text-secondary)'}}>{r.returned} returned · {r.accepted} accepted</div>}</div>)}</details>}
          {/* Loading */}
          {loading && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--cyan)', letterSpacing: '2px' }}>
                <div style={{ width:'10px',height:'10px',border:'2px solid var(--cyan)',borderTopColor:'transparent',borderRadius:'50%',animation:'spin 0.8s linear infinite' }}/>
                SCANNING TRANSIT NETWORKS…
              </div>
              {[0,1,2].map(i => (
                <div key={i} style={{
                  height: '100px', borderRadius: '10px', marginBottom: '8px',
                  background: 'linear-gradient(90deg, var(--surface-1), var(--surface-2), var(--surface-1))',
                  backgroundSize: '200% 100%', animation: `shimmer 1.5s ease ${i*0.15}s infinite`,
                }}/>
              ))}
            </div>
          )}

          {/* Error */}
          {error && !loading && (
            <div style={{
              padding: '20px', borderRadius: '10px', textAlign: 'center',
              background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)',
              color: '#ef4444', fontFamily: 'var(--font-mono)', fontSize: '12px', lineHeight: 1.8,
            }}>
              <div style={{ fontSize: '24px', marginBottom: '8px' }}>⚠️</div>
              {error}
              <div style={{ marginTop: '12px' }}>
                <button onClick={()=>fetchJourneys()} style={{
                  padding: '8px 16px', borderRadius: '7px',
                  border: '1px solid rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.1)',
                  color: '#ef4444', cursor: 'pointer', fontFamily: 'var(--font-ui)', fontSize: '13px', fontWeight: 600,
                }}>Try again</button>
              </div>
            </div>
          )}

          {/* Journeys */}
          {!loading && !error && journeys.length > 0 && (
            <div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '9px', color: 'var(--text-muted)', letterSpacing: '2px', marginBottom: '10px' }}>
                // {journeys.length} ROUTES FOUND · TAP TO EXPAND STEPS
              </div>
              <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:12}}>{['All','Train','Bus','Mixed','Walk','Other'].map(f=><button key={f} onClick={()=>setFilter(f)} style={{padding:'9px 12px',borderRadius:8,border:'1px solid var(--border-default)',background:filter===f?'var(--cyan)':'var(--surface-2)',color:filter===f?'#101820':'var(--text-primary)',fontSize:14}}>{f}</button>)}</div>
              <label style={{display:'block',marginBottom:12,fontSize:14}}>Sort by <select value={sort} onChange={e=>setSort(e.target.value)} style={{padding:8,background:'var(--surface-2)',color:'var(--text-primary)'}}><option value="arrival">Earliest arrival</option><option value="walk">Least walking</option><option value="changes">Fewest changes</option></select></label>
              {!visible.length && <p>No returned routes match this filter.</p>}
              {visible.map((j, i) => (
                <JourneyCard
                  key={journeys.indexOf(j)} journey={j} index={i} from={from} to={to}
                  fastest={j.fastest} active={journeys.indexOf(j) === activeIdx}
                  onClick={() => setActiveIdx(journeys.indexOf(j))}
                />
              ))}
            </div>
          )}

          {/* No results yet */}
          {!loading && !error && journeys.length === 0 && searched && (
            <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '13px', lineHeight: 2 }}>
              <div style={{ fontSize: '32px', marginBottom: '12px', opacity: 0.3 }}>🚌</div>
              No routes found<br/>
              Check destination or try later
            </div>
          )}
        </div>
      </div>
    </>
  )
}
