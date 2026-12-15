import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useAuth } from '../contexts/AuthContext'
import DemoNotice from '../components/DemoNotice'
import ChargerFiltersBar from '../components/charger/ChargerFiltersBar'
import ChargerListView from '../components/charger/ChargerListView'
import ChargerDetailModal from '../components/charger/ChargerDetailModal'
import BookingRequestModal from '../components/booking/BookingRequestModal'
import { DEMO_CHARGERS } from '../data/demoChargers'
import type { Charger, ChargerFilters, PublicChargerRow } from '../types/charger'
import {
  filterChargers,
  getDefaultFilters,
} from '../utils/chargerFilters'
import { mapPublicRowToCharger } from '../utils/chargerAdapters'
import { supabase, isSupabaseConfigured, isTestBackend, backendName } from '../supabaseClient'

// ── Map tile configuration ────────────────────────────────────────────────────
const STADIA_API_KEY = import.meta.env.VITE_STADIA_API_KEY ?? ''
// Stadia tiles require an API key (or domain allowlisting) in production —
// without one they return 401 and the map background stays blank. Fall back
// to CARTO basemaps (free, no key, English-friendly labels) when no key set.
const DEFAULT_TILE_URL = STADIA_API_KEY
  ? `https://tiles.stadiamaps.com/tiles/stamen_terrain/{z}/{x}/{y}{r}.png?api_key=${STADIA_API_KEY}`
  : 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png'

const TILE_URL = import.meta.env.VITE_MAP_TILE_URL || DEFAULT_TILE_URL

const MAP_ATTRIBUTION = STADIA_API_KEY
  ? '&copy; <a href="https://stadiamaps.com/" target="_blank" rel="noopener noreferrer">Stadia Maps</a> ' +
    '&copy; <a href="https://www.stamen.com/" target="_blank" rel="noopener noreferrer">Stamen Design</a> ' +
    '&copy; <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> ' +
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
  : '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors ' +
    '&copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a>'

// ── Custom marker icon generator ─────────────────────────────────────────────
function makeMarkerIcon(isSelected: boolean, isDemo: boolean) {
  const size = isSelected ? 34 : 28
  const bg = isDemo
    ? isSelected ? '#15803d' : '#16a34a'
    : isSelected ? '#0f766e' : '#0d9488'
  const border = isSelected ? '3px solid #facc15' : '3px solid #ffffff'
  const shadow = isSelected
    ? '0 0 0 3px rgba(34, 197, 94, 0.4), 0 4px 10px rgba(0, 0, 0, 0.4)'
    : '0 2px 6px rgba(0, 0, 0, 0.35)'

  return L.divIcon({
    className: '',
    html: `
      <div style="
        width:${size}px;height:${size}px;border-radius:50%;
        background:${bg};border:${border};
        box-shadow:${shadow};
        display:flex;align-items:center;justify-content:center;
        font-size:${isSelected ? 14 : 12}px;line-height:1;color:#fff;font-weight:700;
        cursor:pointer;transition:transform 0.15s ease;
      ">${isDemo ? '⚡' : '🌐'}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2 - 4],
  })
}

// ── Deep-link parameter validation ───────────────────────────────────────────
interface ValidatedDeepLink {
  lat: number
  lng: number
  zoom: number
}

function parseDeepLinkParams(search: string): ValidatedDeepLink | null {
  const params = new URLSearchParams(search)
  const rawLat = params.get('lat')
  const rawLng = params.get('lng')
  const rawZoom = params.get('zoom')

  if (!rawLat || !rawLng || !rawZoom) return null

  const lat = Number(rawLat)
  const lng = Number(rawLng)
  const zoom = Number(rawZoom)

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(zoom)) {
    return null
  }

  if (lat < -90 || lat > 90) return null
  if (lng < -180 || lng > 180) return null
  if (zoom < 1 || zoom > 20) return null

  return { lat, lng, zoom }
}

// ── Component ─────────────────────────────────────────────────────────────────
export default function MapPage() {
  const { user, initialising } = useAuth()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const mapRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<L.Map | null>(null)
  const markersLayerRef = useRef<L.LayerGroup | null>(null)
  const markerMapRef = useRef<Map<string, L.Marker>>(new Map())

  // Discovery Mode: 'community' | 'demo' (initializes to community if deep-linked to a community charger)
  const [discoveryMode, setDiscoveryMode] = useState<'community' | 'demo'>(() => {
    const params = new URLSearchParams(window.location.search)
    return params.has('charger') ? 'community' : 'demo'
  })
  const [communityChargers, setCommunityChargers] = useState<Charger[]>([])
  const [communityLoading, setCommunityLoading] = useState(false)
  const [communityError, setCommunityError] = useState<string | null>(null)

  const [tileError, setTileError] = useState(false)
  const [filters, setFilters] = useState<ChargerFilters>(getDefaultFilters)
  const [selectedChargerId, setSelectedChargerId] = useState<string | null>(null)
  const [detailModalCharger, setDetailModalCharger] = useState<Charger | null>(null)
  const [bookingModalCharger, setBookingModalCharger] = useState<Charger | null>(null)
  const [mobileTab, setMobileTab] = useState<'map' | 'list'>('map')
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)

  const [communityReloadCounter, setCommunityReloadCounter] = useState(0)

  // Query live community chargers from public_chargers view
  useEffect(() => {
    if (discoveryMode !== 'community') return
    let isMounted = true

    if (!isSupabaseConfigured) {
      Promise.resolve().then(() => {
        if (isMounted) {
          setCommunityError('Database is not configured for community listings.')
          setCommunityChargers([])
        }
      })
      return
    }

    Promise.resolve().then(() => {
      if (isMounted) {
        setCommunityLoading(true)
        setCommunityError(null)
      }
    })

    const loadData = async () => {
      try {
        const { data, error } = await supabase
          .from('public_chargers')
          .select('*')
          .order('name')
        if (!isMounted) return
        if (error) {
          setCommunityError(error.message)
          setCommunityChargers([])
        } else {
          const rows = (data as PublicChargerRow[]) || []
          setCommunityChargers(rows.map(mapPublicRowToCharger))
        }
      } catch (err: unknown) {
        if (!isMounted) return
        setCommunityError(err instanceof Error ? err.message : 'Failed to query public_chargers')
        setCommunityChargers([])
      } finally {
        if (isMounted) {
          setCommunityLoading(false)
        }
      }
    }
    void loadData()

    return () => {
      isMounted = false
    }
  }, [discoveryMode, communityReloadCounter])

  const fetchCommunityChargers = useCallback(() => {
    setCommunityReloadCounter((prev) => prev + 1)
  }, [])

  // Active charger dataset
  const activeSourceChargers = useMemo(() => {
    return discoveryMode === 'community' ? communityChargers : DEMO_CHARGERS
  }, [discoveryMode, communityChargers])

  // Filter chargers
  const filteredChargers = useMemo(
    () => filterChargers(activeSourceChargers, filters),
    [activeSourceChargers, filters],
  )

  // Keep a map of all loaded chargers to look up by ID for popups/modals
  const allKnownChargersMap = useMemo(() => {
    const map = new Map<string, Charger>()
    DEMO_CHARGERS.forEach((c) => map.set(c.id, c))
    communityChargers.forEach((c) => map.set(c.id, c))
    return map
  }, [communityChargers])

  // Handle deep-link / sign-in redirect query parameters for charger selection and booking
  useEffect(() => {
    const targetChargerId = searchParams.get('charger')
    const shouldBook = searchParams.get('book') === 'true'
    if (!targetChargerId) return

    // 1. Wait for auth initialization before making booking decisions or routing
    if (initialising) return

    // Ensure we are in community mode
    if (discoveryMode !== 'community') {
      // oxlint-disable-next-line react/set-state-in-effect
      setDiscoveryMode('community')
      return // Next render when community chargers load will pick it up
    }

    const found = allKnownChargersMap.get(targetChargerId)
    if (!found) return

    if (shouldBook && !found.isDemo) {
      // 2. Route signed-out users through sign-in while preserving the destination
      if (!user) {
        navigate(`/signin?redirect=${encodeURIComponent(`/?charger=${targetChargerId}&book=true`)}`)
        return
      }

      setBookingModalCharger(found)
      setDetailModalCharger(null)
    } else {
      setDetailModalCharger(found)
    }

    // Clean query parameters so modal dismissal is not immediately re-opened
    const nextParams = new URLSearchParams(searchParams)
    nextParams.delete('charger')
    nextParams.delete('book')
    setSearchParams(nextParams, { replace: true })
  }, [searchParams, setSearchParams, discoveryMode, allKnownChargersMap, initialising, user, navigate])

  // ── Map Initialization ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!mapRef.current || mapInstanceRef.current) return

    const DEMO_BOUNDS = L.latLngBounds(
      DEMO_CHARGERS.map((c) => [c.lat, c.lng] as [number, number]),
    )

    const deepLink = parseDeepLinkParams(window.location.search)
    const initialCenter: [number, number] = deepLink
      ? [deepLink.lat, deepLink.lng]
      : [33.6642, 73.0714]
    const initialZoom = deepLink ? deepLink.zoom : 12

    const map = L.map(mapRef.current, {
      center: initialCenter,
      zoom: initialZoom,
      zoomControl: true,
      trackResize: true,
    })
    mapInstanceRef.current = map
    ;(mapRef.current as unknown as { _leaflet_map?: L.Map })._leaflet_map = map

    if (!deepLink) {
      map.fitBounds(DEMO_BOUNDS, {
        paddingTopLeft: [48, 48],
        paddingBottomRight: [48, 48],
        maxZoom: 13,
      })
    }

    const tileLayer = L.tileLayer(TILE_URL, {
      attribution: MAP_ATTRIBUTION,
      maxZoom: 20,
    }).addTo(map)

    let failedTileCount = 0
    tileLayer.on('tileerror', () => {
      failedTileCount++
      if (failedTileCount >= 4) {
        setTileError(true)
      }
    })

    tileLayer.on('tileload', () => {
      if (failedTileCount > 0) {
        failedTileCount = 0
        setTileError(false)
      }
    })

    // Dedicated layer group for dynamic charger markers
    const markersLayer = L.layerGroup().addTo(map)
    markersLayerRef.current = markersLayer

    // Popup interaction listener & container click delegation
    const handleContainerClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      const btn = target?.closest<HTMLButtonElement>('[data-detail-id]')
      if (btn) {
        e.stopPropagation()
        const id = btn.getAttribute('data-detail-id')
        if (id) {
          const found = allKnownChargersMap.get(id)
          if (found) {
            setDetailModalCharger(found)
          }
        }
      }
    }
    const container = mapRef.current
    container.addEventListener('click', handleContainerClick)

    map.on('popupopen', (e) => {
      const popupNode = e.popup.getElement()
      if (!popupNode) return
      const btn = popupNode.querySelector<HTMLButtonElement>('[data-detail-id]')
      if (btn) {
        btn.onclick = (ev) => {
          ev.stopPropagation()
          const id = btn.getAttribute('data-detail-id')
          if (id) {
            const found = allKnownChargersMap.get(id)
            if (found) {
              setDetailModalCharger(found)
            }
          }
        }
      }
    })

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ debounceMoveend: true })
    })
    resizeObserver.observe(mapRef.current)

    const frameId = requestAnimationFrame(() => {
      map.invalidateSize()
    })

    return () => {
      cancelAnimationFrame(frameId)
      resizeObserver.disconnect()
      container.removeEventListener('click', handleContainerClick)
      map.remove()
      mapInstanceRef.current = null
    }
  }, [allKnownChargersMap])

  // ── Sync Markers with Filtered Chargers & Selection ────────────────────────
  useEffect(() => {
    const map = mapInstanceRef.current
    const markersLayer = markersLayerRef.current
    if (!map || !markersLayer) return

    markersLayer.clearLayers()
    markerMapRef.current.clear()

    filteredChargers.forEach((charger) => {
      const isSelected = charger.id === selectedChargerId
      const icon = makeMarkerIcon(isSelected, charger.isDemo)

      const marker = L.marker([charger.lat, charger.lng], { icon })
        .addTo(markersLayer)
        .bindPopup(
          `<div style="font-family:system-ui,sans-serif;font-size:12px;line-height:1.45;min-width:190px;">
            <div style="display:flex;align-items:center;gap:4px;margin-bottom:3px;">
              <span style="font-size:9px;font-weight:700;background:${
                charger.isDemo ? '#fef3c7;color:#78350f;' : '#ccfbf1;color:#115e59;'
              }padding:2px 4px;border-radius:3px;">${charger.isDemo ? 'DEMO' : 'COMMUNITY'}</span>
              <strong style="font-size:13px;color:#111827;">${charger.name.replace('[DEMO] ', '')}</strong>
            </div>
            <span style="color:#6b7280;font-size:11px;">📍 ${
              charger.isApproximateLocation ? 'Approx. ' : ''
            }${charger.area}, ${charger.city}</span><br/>
            <div style="margin:4px 0;padding:4px;background:#f9fafb;border-radius:4px;font-size:11px;">
              <b>Type:</b> ${charger.connector} (${charger.currentType})<br/>
              <b>Power:</b> ${charger.powerKw} kW · <b>Access:</b> ${charger.accessType}<br/>
              <b>Rate:</b> ${charger.pricing.currency} ${charger.pricing.rate}/${charger.pricing.unit}
            </div>
            <button
              data-detail-id="${charger.id}"
              style="
                background:#15803d;color:#fff;border:none;border-radius:6px;
                padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;
                width:100%;margin-top:4px;
              "
            >View Full Details →</button>
          </div>`,
          {
            maxWidth: 240,
            autoPan: true,
            autoPanPaddingTopLeft: L.point(10, 72),
            autoPanPaddingBottomRight: L.point(10, 20),
          },
        )

      marker.on('click', () => {
        setSelectedChargerId(charger.id)
      })

      if (isSelected) {
        marker.openPopup()
      }

      markerMapRef.current.set(charger.id, marker)
    })
  }, [filteredChargers, selectedChargerId])

  // Invalidate map size when switching to map tab
  useEffect(() => {
    if (mobileTab === 'map' && mapInstanceRef.current) {
      setTimeout(() => {
        const map = mapInstanceRef.current
        if (!map) return
        map.invalidateSize()
        if (selectedChargerId) {
          const marker = markerMapRef.current.get(selectedChargerId)
          if (marker) marker.openPopup()
        }
      }, 100)
    }
  }, [mobileTab, selectedChargerId])

  // ── Handlers ────────────────────────────────────────────────────────────────
  function handleSelectCharger(charger: Charger) {
    setSelectedChargerId(charger.id)
    setMobileTab('map')
    const map = mapInstanceRef.current
    if (map) {
      const marker = markerMapRef.current.get(charger.id)
      if (marker) {
        marker.openPopup()
      }
    }
  }

  function handleShowResultsOnMap() {
    const map = mapInstanceRef.current
    if (!map || filteredChargers.length === 0) return

    const bounds = L.latLngBounds(
      filteredChargers.map((c) => [c.lat, c.lng] as [number, number]),
    )
    map.fitBounds(bounds, {
      padding: [48, 48],
      maxZoom: 14,
    })

    setMobileTab('map')
  }

  function handleResetFilters() {
    setFilters(getDefaultFilters())
    setSelectedChargerId(null)
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full h-full overflow-hidden bg-white">
      {/* Top Banner: Demo Notice vs Community Notice */}
      <div className="shrink-0">
        {discoveryMode === 'demo' ? (
          <DemoNotice />
        ) : (
          <div className="bg-teal-900 text-teal-100 text-xs px-4 py-2.5 border-b border-teal-800 flex flex-wrap items-center justify-between gap-2 shadow-xs">
            <div className="flex items-center gap-2">
              <span className="font-bold bg-teal-800 text-teal-200 px-2 py-0.5 rounded text-[11px] border border-teal-700">
                🌐 COMMUNITY DISCOVERY
              </span>
              <span>
                Showing approved host-provided listings. Public pins represent approximate neighbourhood locations for host privacy.
              </span>
            </div>
            {isTestBackend && (
              <span className="text-[11px] bg-teal-800/80 px-2 py-0.5 rounded font-mono text-teal-200">
                Backend: {backendName}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Tile-load error alert */}
      {tileError && (
        <div
          role="alert"
          className="shrink-0 bg-red-50 border-b border-red-300 px-4 py-2 text-xs text-red-800 text-center"
        >
          Map tiles failed to load. Check your internet connection or try refreshing.
        </div>
      )}

      {/* Mobile Tab Switcher & Mobile Filters Toggle Bar (< md) */}
      <div className="md:hidden flex items-center justify-between border-b border-gray-200 bg-white px-3 py-2 shrink-0">
        <div className="flex bg-gray-100 p-0.5 rounded-lg border border-gray-200 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setMobileTab('map')}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              mobileTab === 'map'
                ? 'bg-white text-green-800 shadow-xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            🗺️ Map
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('list')}
            className={`px-3 py-1.5 rounded-md transition-colors ${
              mobileTab === 'list'
                ? 'bg-white text-green-800 shadow-xs'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            📋 List ({filteredChargers.length})
          </button>
        </div>

        <button
          type="button"
          onClick={() => setMobileFiltersOpen((o) => !o)}
          className={`text-xs font-semibold px-2.5 py-1.5 rounded-lg border transition-colors flex items-center gap-1 ${
            mobileFiltersOpen
              ? 'bg-green-700 text-white border-green-700'
              : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
          }`}
          aria-expanded={mobileFiltersOpen}
        >
          <span>🔍 Filters</span>
        </button>
      </div>

      {/* Mobile Collapsible Filters Panel */}
      {mobileFiltersOpen && (
        <div className="md:hidden shrink-0 border-b border-gray-200 shadow-inner">
          <ChargerFiltersBar
            filters={filters}
            onChange={setFilters}
            onReset={handleResetFilters}
            totalCount={activeSourceChargers.length}
            filteredCount={filteredChargers.length}
            discoveryMode={discoveryMode}
            onModeChange={(m) => {
              setDiscoveryMode(m)
              setSelectedChargerId(null)
            }}
          />
        </div>
      )}

      {/* Main Content Area: Split View on Desktop, Toggled View on Mobile */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row relative overflow-hidden">
        {/* Left Sidebar on Desktop / Mobile List View */}
        <div
          className={`flex flex-col border-r border-gray-200 bg-white shrink-0 md:w-96 lg:w-[420px] ${
            mobileTab === 'list' ? 'flex-1' : 'hidden md:flex'
          }`}
        >
          {/* Desktop Filters Bar with Mode Switcher */}
          <div className="hidden md:block shrink-0">
            <ChargerFiltersBar
              filters={filters}
              onChange={setFilters}
              onReset={handleResetFilters}
              totalCount={activeSourceChargers.length}
              filteredCount={filteredChargers.length}
              discoveryMode={discoveryMode}
              onModeChange={(m) => {
                setDiscoveryMode(m)
                setSelectedChargerId(null)
              }}
            />
          </div>

          {/* Charger List View */}
          <ChargerListView
            chargers={filteredChargers}
            selectedChargerId={selectedChargerId}
            onSelect={handleSelectCharger}
            onViewDetails={(charger) => setDetailModalCharger(charger)}
            onResetFilters={handleResetFilters}
            onShowResultsOnMap={handleShowResultsOnMap}
            discoveryMode={discoveryMode}
            isLoading={discoveryMode === 'community' && communityLoading}
            errorMessage={discoveryMode === 'community' ? communityError : null}
            onRetry={fetchCommunityChargers}
          />
        </div>

        {/* Right Map View on Desktop / Mobile Map View */}
        <div
          className={`flex-1 min-h-0 relative ${
            mobileTab === 'map' ? 'flex flex-col' : 'hidden md:flex md:flex-col'
          }`}
        >
          <div className="absolute top-3 right-3 z-400">
            <button
              type="button"
              onClick={handleShowResultsOnMap}
              className="bg-white/95 hover:bg-white text-gray-800 text-xs font-semibold px-3 py-1.5 rounded-lg shadow-md border border-gray-200 backdrop-blur-xs flex items-center gap-1.5 transition-all"
            >
              🎯 Fit results
            </button>
          </div>

          <div
            ref={mapRef}
            className="cn-map flex-1 min-h-0 w-full h-full"
            aria-label="Charger map"
          />
        </div>
      </div>

      {/* Detail Modal */}
      <ChargerDetailModal
        charger={detailModalCharger}
        onClose={() => setDetailModalCharger(null)}
        onRequestBooking={(charger) => {
          setDetailModalCharger(null)
          setBookingModalCharger(charger)
        }}
      />

      {/* Booking Request Modal */}
      <BookingRequestModal
        isOpen={Boolean(bookingModalCharger)}
        charger={bookingModalCharger}
        onClose={() => setBookingModalCharger(null)}
      />
    </div>
  )
}
