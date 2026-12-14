interface ImportMetaEnv {
  /** Overrides of the live tile hosts, set in apps/playground/.env. */
  readonly VITE_DEM_URL?: string
  readonly VITE_IMAGERY_URL?: string
  readonly VITE_MAP_STYLE_URL?: string
  readonly VITE_OPENMAPTILES_URL?: string
  readonly VITE_SATELLITE_URL?: string
  readonly VITE_TERRAIN_URL?: string
}
