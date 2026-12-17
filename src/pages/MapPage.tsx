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
import { IconMap, IconPin, IconSearch } from '../components/ui/icons'

// -- Map tile configuration ----------------------------------------------------
const STADIA_API_KEY = import.meta.env.VITE_STADIA_API_KEY ?? ''
// Stadia tiles require an API key (or domain allowlisting) in production —
// without one they return 401 and the map background stays blank. Fall back
// to OpenStreetMap standard tiles (free, no key) when no key is set.
// (CARTO basemaps also require a key now — watermarked tiles.)
const DEFAULT_TILE_URL = STADIA_API_KEY
  ? `https://tiles.stadiamaps.com/tiles/stamen_terrain/{z}/{x}/{y}{r}.png?api_key=${STADIA_API_KEY}`
  : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

const TILE_URL = import.meta.env.VITE_MAP_TILE_URL || DEFAULT_TILE_URL

const MAP_ATTRIBUTION = STADIA_API_KEY
  ? '&copy; <a href="https://stadiamaps.com/" target="_blank" rel="noopener noreferrer">Stadia Maps</a> ' +
    '&copy; <a href="https://www.stamen.com/" target="_blank" rel="noopener noreferrer">Stamen Design</a> ' +
    '&copy; <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> ' +
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
  : '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'

// -- Price-pin marker icon generator ----------------------------------------
// Community chargers get a dark-green price label, demo chargers a gray one
// (cn-price-pin classes live in index.css). The label width is estimated from
// its text length so Leaflet can centre the pin on the coordinate.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function makeMarkerIcon(charger: Charger, isSelected: boolean) {
  const label = `${charger.pricing.currency} ${charger.pricing.rate}/${charger.pricing.unit}`
  const width = Math.ceil(label.length * 7.4) + 24
  const height = 26
  const pinClass = charger.isDemo
    ? 'cn-price-pin cn-price-pin-demo'
    : 'cn-price-pin cn-price-pin-community'
  const selectedStyle = isSelected
    ? 'outline:2px solid #facc15;outline-offset:1px;transform:scale(1.12);'
    : ''

  return L.divIcon({
    className: '',
    html: `<div class="${pinClass}" style="width:${width}px;height:${height}px;display:flex;align-items:center;justify-content:center;cursor:pointer;${selectedStyle}">${escapeHtml(label)}</div>`,
    iconSize: [width, height],
    iconAnchor: [width / 2, height / 2],
    popupAnchor: [0, -height / 2 - 4],
  })
}

// -- Deep-link parameter validation -------------------------------------------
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

// -- Component -----------------------------------------------------------------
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

  // -- Map Initialization ------------------------------------------------------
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

  // -- Sync Markers with Filtered Chargers & Selection ------------------------
  useEffect(() => {
    const map = mapInstanceRef.current
    const markersLayer = markersLayerRef.current
    if (!map || !markersLayer) return

    markersLayer.clearLayers()
    markerMapRef.current.clear()

    filteredChargers.forEach((charger) => {
      const isSelected = charger.id === selectedChargerId
      const icon = makeMarkerIcon(charger, isSelected)

      const marker = L.marker([charger.lat, charger.lng], {
        icon,
        zIndexOffset: isSelected ? 1000 : 0,
      })
        .addTo(markersLayer)
        .bindPopup(
          `<div style="font-family:Inter,system-ui,sans-serif;font-size:12px;line-height:1.45;min-width:200px;color:#0f172a;">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;flex-wrap:wrap;">
              <span style="font-size:12px;font-weight:600;background:${
                charger.isDemo ? '#eef2f6;color:#475569;' : '#dcfce7;color:#166534;'
              }padding:2px 8px;border-radius:999px;">${charger.isDemo ? 'Demo' : 'Community'}</span>
              <strong style="font-size:13px;">${escapeHtml(charger.name.replace('[DEMO] ', ''))}</strong>
            </div>
            <span style="color:#52637a;font-size:12px;">${
              charger.isApproximateLocation ? 'Approx. ' : ''
            }${escapeHtml(charger.area)}, ${escapeHtml(charger.city)}</span><br/>
            <div style="margin:6px 0;padding:7px 9px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;">
              <span style="color:#52637a;">Type</span> ${escapeHtml(charger.connector)} (${escapeHtml(charger.currentType)})<br/>
              <span style="color:#52637a;">Power</span> ${charger.powerKw} kW · <span style="color:#52637a;">Access</span> ${escapeHtml(charger.accessType.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()))}<br/>
              <span style="color:#52637a;">Rate</span> ${escapeHtml(charger.pricing.currency)} ${charger.pricing.rate}/${escapeHtml(charger.pricing.unit)}
            </div>
            <button
              data-detail-id="${escapeHtml(charger.id)}"
              style="
                background:#15803d;color:#fff;border:none;border-radius:9px;
                padding:7px 10px;font-size:12px;font-weight:650;cursor:pointer;
                width:100%;margin-top:2px;font-family:inherit;
              "
            >View full details</button>
          </div>`,
          {
            maxWidth: 250,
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

  // -- Handlers ----------------------------------------------------------------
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
    <div className="flex flex-col flex-1 min-h-0 w-full h-full overflow-hidden bg-[#f4f6f8]">
      {/* Top Banner: Demo Notice vs Community Notice */}
      <div className="shrink-0">
        {discoveryMode === 'demo' ? (
          <DemoNotice />
        ) : (
          <div className="bg-white text-xs px-4 py-1.5 border-b border-slate-200 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-600">
            <span className="cn-chip">Community</span>
            <span>
              Showing approved host-provided listings. Public pins represent approximate neighbourhood locations for host privacy.
            </span>
            {isTestBackend && (
              <span className="cn-chip cn-chip-gray font-mono">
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
          className="shrink-0 bg-red-50 border-b border-red-200 px-4 py-2 text-xs text-red-800 text-center"
        >
          Map tiles failed to load. Check your internet connection or try refreshing.
        </div>
      )}

      {!user && (
        <p className="shrink-0 border-b border-slate-200 bg-white px-4 py-2.5 text-sm leading-relaxed text-slate-700 md:hidden">
          Book a neighbour&apos;s charger in Islamabad and Rawalpindi.
        </p>
      )}

      {/* Mobile Tab Switcher & Mobile Filters Toggle Bar (< md) */}
      <div className="md:hidden flex items-center justify-between border-b border-slate-200 bg-white px-3 py-2 shrink-0">
        <div className="flex bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setMobileTab('map')}
            className={`px-3 py-1.5 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer ${
              mobileTab === 'map'
                ? 'bg-white text-green-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <IconMap className="w-4 h-4" />
            Map
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('list')}
            className={`px-3 py-1.5 rounded-md transition-colors flex items-center gap-1.5 cursor-pointer ${
              mobileTab === 'list'
                ? 'bg-white text-green-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <IconPin className="w-4 h-4" />
            List (<span className="cn-num">{filteredChargers.length}</span>)
          </button>
        </div>

        <button
          type="button"
          onClick={() => setMobileFiltersOpen((o) => !o)}
          className={`text-xs font-semibold px-2.5 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 cursor-pointer ${
            mobileFiltersOpen
              ? 'bg-green-700 text-white border-green-700'
              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
          }`}
          aria-expanded={mobileFiltersOpen}
        >
          <IconSearch className="w-4 h-4" />
          <span>Filters</span>
        </button>
      </div>

      {/* Mobile Collapsible Filters Panel */}
      {mobileFiltersOpen && (
        <div className="md:hidden shrink-0 border-b border-slate-200">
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
          className={`flex flex-col min-h-0 border-r border-slate-200 bg-white shrink-0 md:w-[420px] ${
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
              className="cn-btn-secondary cn-btn-sm shadow-md"
            >
              <IconPin className="w-4 h-4" />
              Fit results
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
