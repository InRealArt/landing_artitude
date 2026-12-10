'use client'

import { useRef, useState, useEffect } from 'react'
import { AttributionControl, MapContainer, TileLayer, Marker, useMap } from 'react-leaflet'
import { gsap } from '@/lib/gsap'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { GmbLocation } from '@/types/gmb'

// Disable Leaflet's default icon resolution (broken by bundlers). All markers use divIcon exclusively.
delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl

interface LeafletMapProps {
  locations: GmbLocation[]
  joinLabel: string
  mapsLabel: string
  /** Grande carte (fenêtre) : zoom à la molette, cadrage et fiche adaptés. */
  expanded?: boolean
  onJoin?: () => void
}

const FALLBACK_IMAGE = 'https://images.unsplash.com/photo-1541701494587-cb58502866ab?q=80&w=150&auto=format&fit=crop'

function createPinIcon(num: string, isActive: boolean) {
  return L.divIcon({
    className: '',
    html: `<div class="ira-marker" data-num="${num}">
      <span class="ira-marker__ping${isActive ? ' ira-marker__ping--active' : ''}"></span>
      <svg class="ira-marker__pin${isActive ? ' ira-marker__pin--active' : ''}" width="22" height="31" viewBox="0 0 30 42" xmlns="http://www.w3.org/2000/svg">
        <path d="M15 0C6.716 0 0 6.716 0 15c0 10.5 15 27 15 27s15-16.5 15-27c0-8.284-6.716-15-15-15z" />
      </svg>
      <span class="ira-marker__label${isActive ? ' ira-marker__label--active' : ''}">${num}</span>
    </div>`,
    iconSize: [22, 31],
    iconAnchor: [11, 31],
  })
}

// Zoom controls: must be inside MapContainer to access useMap()
function ZoomControls() {
  const map = useMap()
  return (
    <div className="absolute top-4 right-4 z-[1000] flex flex-col border border-white/20 shadow-lg overflow-hidden">
      <button
        aria-label="Zoom in"
        onClick={() => map.zoomIn()}
        className="w-8 h-8 flex items-center justify-center bg-canvas/90 hover:bg-canvas text-inkBlack text-base leading-none transition-colors duration-150 border-b border-white/20"
      >
        +
      </button>
      <button
        aria-label="Zoom out"
        onClick={() => map.zoomOut()}
        className="w-8 h-8 flex items-center justify-center bg-canvas/90 hover:bg-canvas text-inkBlack text-base leading-none transition-colors duration-150"
      >
        −
      </button>
    </div>
  )
}

// Nudges markers that render within `minPx` pixels of each other so pins don't fully overlap.
// Only affects the on-screen position, not the underlying location data (used for the info card).
function useDeclusteredPositions(map: L.Map, locations: GmbLocation[], minPx = 28) {
  const [positions, setPositions] = useState<L.LatLng[]>([])

  useEffect(() => {
    if (!locations.length) return

    const recompute = () => {
      const points = locations.map((l) => map.latLngToLayerPoint([l.lat, l.lng]))

      for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
          const dx = points[j].x - points[i].x
          const dy = points[j].y - points[i].y
          const dist = Math.sqrt(dx * dx + dy * dy)
          if (dist < minPx) {
            const angle = dist === 0 ? Math.random() * Math.PI * 2 : Math.atan2(dy, dx)
            const push = (minPx - dist) / 2 + 2
            points[i] = points[i].add([-Math.cos(angle) * push, -Math.sin(angle) * push])
            points[j] = points[j].add([Math.cos(angle) * push, Math.sin(angle) * push])
          }
        }
      }

      setPositions(points.map((p) => map.layerPointToLatLng(p)))
    }

    recompute()
    map.on('zoomend moveend', recompute)
    return () => { map.off('zoomend moveend', recompute) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, locations, minPx])

  return positions
}

// Inner component: runs inside MapContainer so useMap() works
function MapContent({
  locations,
  active,
  onSelect,
  expanded,
}: {
  locations: GmbLocation[]
  active: number
  expanded: boolean
  onSelect: (idx: number) => void
}) {
  const map = useMap()
  const positions = useDeclusteredPositions(map, locations)

  useEffect(() => {
    if (!locations.length) return
    const bounds = L.latLngBounds(locations.map((l) => [l.lat, l.lng] as [number, number]))
    const fit = () => {
      map.invalidateSize()
      map.fitBounds(
        bounds,
        expanded
          ? { paddingTopLeft: [40, 40], paddingBottomRight: [40, 160], maxZoom: 7 }
          : { paddingTopLeft: [80, 30], paddingBottomRight: [120, 120], maxZoom: 6 },
      )
    }
    map.whenReady(fit)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (positions.length !== locations.length) return null

  return (
    <>
      <TileLayer
        url={`https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${process.env.NEXT_PUBLIC_CARTO_API_KEY}`}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a>'
        subdomains="abcd"
        maxZoom={18}
      />
      {locations.map((loc, idx) => (
        <Marker
          key={loc.id}
          position={positions[idx]}
          icon={createPinIcon(String(idx + 1).padStart(2, '0'), idx === active)}
          eventHandlers={{ click: () => onSelect(idx) }}
        />
      ))}
    </>
  )
}

export default function LeafletMap({ locations, joinLabel, mapsLabel, expanded = false, onJoin }: LeafletMapProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)

  const handleSelect = (idx: number) => {
    const el = cardRef.current
    if (!el) { setActive(idx); return }
    gsap.to(el, {
      opacity: 0, y: 8, duration: 0.15,
      onComplete: () => {
        setActive(idx)
        gsap.to(el, { opacity: 1, y: 0, duration: 0.25, ease: 'power2.out' })
      },
    })
  }

  const loc = locations[active]
  const img = loc.imageUrl ?? FALLBACK_IMAGE

  return (
    <>
      <style>{`
        .ira-marker { position: relative; width: 22px; height: 31px; cursor: pointer; }
        .ira-marker__pin {
          position: absolute; top: 0; left: 0;
          fill: #fff;
          stroke: rgba(0,0,0,0.2); stroke-width: 1px;
          transition: transform 0.2s, fill 0.2s;
          transform-origin: 11px 31px;
          z-index: 1;
        }
        .ira-marker__pin--active { fill: #b89c72; }
        .ira-marker:hover .ira-marker__pin { transform: scale(1.1); }
        .ira-marker__label {
          position: absolute; top: 5px; left: 0; width: 22px;
          text-align: center; font-size: 7px; font-weight: 700;
          color: #000; font-family: ui-monospace, monospace;
          z-index: 2; pointer-events: none;
        }
        .ira-marker__label--active { color: #fff; }
        .ira-marker__ping {
          position: absolute; top: 2px; left: 2px; width: 18px; height: 18px;
          border-radius: 50%;
          background: rgba(184,156,114,0.25); z-index: 0; display: none;
          animation: ira-ping 1.4s cubic-bezier(0,0,0.2,1) infinite;
        }
        .ira-marker__ping--active { display: block; }
        @keyframes ira-ping {
          0% { transform: scale(1); opacity: 0.7; }
          100% { transform: scale(2.4); opacity: 0; }
        }
        .leaflet-container { background: #1a1a1a !important; }
        .leaflet-marker-icon { cursor: pointer !important; }
        .leaflet-container .leaflet-control-attribution { background: rgba(26, 26, 26, 0.8); color: rgba(255, 255, 255, 0.7); font-size: 9px; }
        .leaflet-container .leaflet-control-attribution a { color: rgba(255, 255, 255, 0.9); }
      `}</style>

      <MapContainer
        center={[46.0, 1.0]}
        zoom={5}
        style={{ width: '100%', height: '100%' }}
        zoomControl={false}
        attributionControl={false}
        scrollWheelZoom={expanded}
        doubleClickZoom={expanded}
      >
        {/* Top-left: the info card covers the bottom of the map and the zoom controls sit top-right. CARTO requires this credit to stay visible. */}
        <AttributionControl position="topleft" prefix={false} />
        <MapContent locations={locations} active={active} onSelect={handleSelect} expanded={expanded} />
        <ZoomControls />
      </MapContainer>

      {/* Info card overlay */}
      <div
        ref={cardRef}
        className={`absolute bottom-4 left-4 right-4 z-[1000] bg-canvas border border-borderLight p-4 shadow-2xl ${expanded ? 'sm:right-auto sm:w-[28rem]' : ''}`}
      >
        <div className="flex gap-4 items-center">
          <div
            className="w-16 h-16 flex-shrink-0 border border-borderLight bg-softGray"
            style={{
              backgroundImage: `url(${img})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              filter: 'grayscale(100%)',
            }}
          />
          <div className="flex-1 space-y-1 min-w-0">
            <div className={`flex items-center justify-between gap-2 ${expanded ? 'flex-wrap' : ''}`}>
              <h4 className={`font-serif font-bold text-inkBlack text-sm ${expanded ? '' : 'truncate'}`}>{loc.title}</h4>
              {loc.category && (
                <span className="flex-shrink-0 border border-borderLight text-inkBlack text-[8px] uppercase tracking-widest px-2 py-0.5 font-semibold font-display">
                  {loc.category}
                </span>
              )}
            </div>
            <p className="text-[10px] text-grayText font-light line-clamp-2 font-sans leading-relaxed">
              {loc.description ?? loc.address}
            </p>
            {loc.mapsUrl && (
              <a
                href={loc.mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block pt-1 text-[9px] text-inkBlack underline underline-offset-2 hover:text-gold tracking-wider font-semibold uppercase font-display"
              >
                {mapsLabel} ↗
              </a>
            )}
            <div className="flex items-center justify-between pt-1">
              <span className="text-[9px] text-grayText uppercase tracking-wider font-display">📍 {loc.address}</span>
              <a href="#register" onClick={onJoin} className="text-[9px] text-gold hover:underline tracking-wider font-semibold uppercase font-display">
                {joinLabel}
              </a>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
