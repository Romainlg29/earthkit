import { AnchorHtml, Imagery, MapStyleSource } from '@earthkit/globe/react'
import { GeoJSONProvider, PhotonProvider, type GeocoderService } from '@earthkit/geocoder'
import { GeocoderInput, GeocoderProvider, GeocoderResults, useGeocoder } from '@earthkit/geocoder/react'
import type { FeatureCollection } from 'geojson'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { rasterBasemapStyle, useFixtures } from './data'
import { ControlStatus } from './controls'
import { ExampleShell } from './ExampleShell'
import { peaks } from './peaks'

/** The fixture terrain's places, for the browser checks (the sandbox reaches no geocoding service). */
const FIXTURE_PLACES: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', id: 'peak', properties: { name: 'Fixture Peak', region: 'Synthetic range' }, geometry: { type: 'Point', coordinates: [-90, 0] } },
    {
      type: 'Feature',
      id: 'basin',
      properties: { name: 'Fixture Basin', region: 'Synthetic range' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-90.6, -0.5],
            [-89.4, -0.5],
            [-89.4, 0.5],
            [-90.6, 0.5],
            [-90.6, -0.5],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'ridge',
      properties: { name: 'Fixture Ridge Trail', region: 'Synthetic range' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-90.05, 0.02],
          [-89.95, 0.02],
        ],
      },
    },
  ],
}

export const createProviders = (): GeocoderService[] => {
  if (useFixtures) return [new GeoJSONProvider({ features: FIXTURE_PLACES, description: 'region' })]

  return [
    // The app's own places first, searched in memory…
    new GeoJSONProvider({
      name: 'peaks',
      features: peaks,
      description: feature => `Summit, ${feature.properties?.elevationMeters} m, ${feature.properties?.country}`,
    }),
    // …then OpenStreetMap through komoot's Photon, built for search as you type.
    new PhotonProvider({ url: 'https://photon.komoot.io' }),
  ]
}

/** The search box: an input and a list from the library's combobox parts. The library ships none of the styling. */
export const SearchBox = () => {
  const [results, status, query, resultsQuery] = useGeocoder(state => [state.results, state.status, state.query, state.resultsQuery] as const)
  const empty = status === 'success' && results.length === 0 && resultsQuery === query

  return (
    <div className="example-search">
      <label htmlFor="geocoder-search" className="example-search-label">
        Search places
      </label>
      <GeocoderInput id="geocoder-search" placeholder={useFixtures ? 'Try “fixture”' : 'Try “Chamonix” or “Everest”'} data-testid="geocoder-input" />
      <GeocoderResults className="example-search-results" aria-label="Places">
        {result => (
          <>
            <strong>{result.name}</strong>
            {result.description !== '' && <span>{result.description}</span>}
          </>
        )}
      </GeocoderResults>
      <p className="example-status" role="status" data-testid="geocoder-status">
        {status === 'loading' ? 'Searching…' : status === 'error' ? 'The search service did not answer.' : empty ? 'No place found.' : ' '}
      </p>
    </div>
  )
}

/** What a click on the map found: the reverse search's best place. */
const ReverseStatus = () => {
  const reverse = useGeocoder(state => state.reverse)
  const best = reverse.results[0]

  return (
    <div data-testid="geocoder-reverse">
      <ControlStatus>
        {reverse.status === 'idle'
          ? 'Click the map to see what is there.'
          : reverse.status === 'loading'
            ? 'Looking up…'
            : best === undefined
              ? 'Nothing named here.'
              : `Here: ${best.name}${best.description === '' ? '' : `, ${best.description}`}`}
      </ControlStatus>
    </div>
  )
}

/** The selected place, drawn by the app: the geocoder only holds it in its state. */
const SelectedPlace = () => {
  const selected = useGeocoder(state => state.selected)

  if (selected === null) return null

  return (
    <AnchorHtml position={selected.position} anchor="bottom">
      <div className="example-pin" role="img" aria-label={selected.name} />
    </AnchorHtml>
  )
}

/** Hands the geocoder to `window`, so the browser checks can drive it. */
const ExposeGeocoder = () => {
  const geocoder = useGeocoder()

  useEffect(() => {
    ;(window as unknown as { geocoder: unknown }).geocoder = geocoder
  }, [geocoder])

  return null
}

const SearchProvider = ({ children }: { children?: ReactNode }) => {
  const [providers] = useState(createProviders)

  return (
    <GeocoderProvider provider={providers} reverseOnClick>
      <ExposeGeocoder />
      {children}
    </GeocoderProvider>
  )
}

/**
 * `?example=geocoder`: place search with `@earthkit/geocoder`, a headless plugin. Typing searches the app's own
 * summits in memory and OpenStreetMap through Photon; the arrow keys and Enter pick a place, the camera flies there and
 * a pin drops on it. A click on the map reverse geocodes it.
 */
export const GeocoderExample = () => {
  const style = useMemo(() => rasterBasemapStyle({ 'raster-saturation': -0.2 }, 'map'), [])

  return (
    <ExampleShell
      title="Search places"
      description="Type a place's name: results come as you type, from the app's own summits and from OpenStreetMap. Pick one with the arrow keys and Enter, or a tap, and the camera flies there. Tap the map to look up what is there."
      camera={
        useFixtures
          ? { center: [-90, 0, 0], distanceMeters: 400_000, headingDegrees: 0, pitchDegrees: -90 }
          : { center: [10, 30, 0], distanceMeters: 14_000_000, headingDegrees: 0, pitchDegrees: -90 }
      }
      provider={SearchProvider}
      panel={
        <>
          <SearchBox />
          <ReverseStatus />
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <SelectedPlace />
    </ExampleShell>
  )
}
