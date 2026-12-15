/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Supabase project URL — copy from Project → Settings → API */
  readonly VITE_SUPABASE_URL: string
  /** Supabase anon (public) key — safe to expose in browser code */
  readonly VITE_SUPABASE_ANON_KEY: string
  /**
   * Optional: override map tile URL.
   * Default: Stadia Maps OSM Bright (English place labels with Latin script fallback)
   */
  readonly VITE_MAP_TILE_URL?: string
  /**
   * Optional: Stadia Maps API Key.
   * Not needed for local development on localhost / 127.0.0.1.
   * For production, register a free account at https://client.stadiamaps.com/
   * and configure domain restrictions or provide this key.
   */
  readonly VITE_STADIA_API_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
