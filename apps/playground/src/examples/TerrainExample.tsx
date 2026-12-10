import type { Earth as EarthImpl } from '@earthkit/globe'
import type { StyleSpecification, LayerSpecification, RasterDEMSourceSpecification } from '@earthkit/globe/vector'
import { Imagery, MapStyleSource, RasterDemSource } from '@earthkit/globe/react'
import { TERRAIN_STYLE_PRESETS, type TerrainStylePreset } from '@earthkit/terrain-style'
import { useTerrainStyle } from '@earthkit/terrain-style/react'
import { useMemo, useState } from 'react'

import { elevationAttribution, elevationTilesUrl, rasterAttribution, rasterTilesUrl, useFixtures } from './data'
import { SegmentedControl, SelectControl, SliderControl } from './controls'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, placesFor, type Place } from './places'

const MOUNTAINS = placesFor<Place>(
  [
    { name: 'Matterhorn', view: { center: [7.6586, 45.9763, 3600], distanceMeters: 16_000, headingDegrees: -110, pitchDegrees: -18 } },
    { name: 'Everest', view: { center: [86.925, 27.9881, 7000], distanceMeters: 32_000, headingDegrees: 200, pitchDegrees: -16 } },
    { name: 'Grand Canyon', view: { center: [-112.11, 36.1, 1500], distanceMeters: 22_000, headingDegrees: 20, pitchDegrees: -28 } },
    { name: 'Mount Fuji', view: { center: [138.7274, 35.3606, 2500], distanceMeters: 40_000, headingDegrees: -40, pitchDegrees: -20 } },
  ],
  [{ name: 'Fixture peak', view: { center: [-90, 0, 2000], distanceMeters: 60_000, headingDegrees: 30, pitchDegrees: -25 } }],
)

type Look = 'relief' | 'map' | 'stylized'

/**
 * Colour relief and hillshade from the same Terrarium tiles the terrain is built from (`raster-dem`), or
 * OpenStreetMap with a softer hillshade on top. The stylised look has no style: the terrain material colours the
 * ground by elevation and slope (`@earthkit/terrain-style`: a preset, or an expression of your own).
 */
const terrainStyle = (look: Look): StyleSpecification | null => {
  if (look === 'stylized') return null

  const demSource: RasterDEMSourceSpecification = {
    type: 'raster-dem',
    tiles: [elevationTilesUrl],
    tileSize: 256,
    maxzoom: useFixtures ? 12 : 15,
    encoding: 'terrarium',
    attribution: elevationAttribution,
  }
  const hillshade = (exaggeration: number): LayerSpecification => ({
    id: 'hillshade',
    type: 'hillshade',
    source: 'dem',
    paint: { 'hillshade-exaggeration': exaggeration, 'hillshade-shadow-color': '#2b2140' },
  })

  if (look === 'map') {
    return {
      version: 8,
      sources: { dem: demSource, basemap: { type: 'raster', tiles: [rasterTilesUrl], tileSize: 256, maxzoom: 19, attribution: rasterAttribution } },
      layers: [{ id: 'basemap', type: 'raster', source: 'basemap' }, hillshade(0.35)],
    }
  }

  return {
    version: 8,
    sources: { dem: demSource },
    layers: [
      {
        id: 'relief',
        type: 'color-relief',
        source: 'dem',
        paint: {
          'color-relief-color': [
            'interpolate',
            ['linear'],
            ['elevation'],
            -6000,
            '#284b6e',
            -1,
            '#9cc3df',
            0,
            '#5d9a5a',
            600,
            '#a3c27a',
            1500,
            '#e3d595',
            2500,
            '#c09468',
            3500,
            '#8f7464',
            4500,
            '#e8e8ee',
            6500,
            '#ffffff',
          ],
        },
      },
      hillshade(0.6),
    ],
  }
}

/**
 * `?example=terrain`: terrain from Terrarium elevation tiles (`<RasterDemSource>`), shaded with colour relief and
 * hillshade from the same tiles, or stylised with no imagery at all (`useTerrainStyle` from `@earthkit/terrain-style`, its
 * presets one click apart), with an exaggeration slider (`<Terrain exaggeration>`).
 */
export const TerrainExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [mountain, setMountain] = useState<Place>(MOUNTAINS[0]!)
  const [look, setLook] = useState<Look>('relief')
  const [exaggeration, setExaggeration] = useState(1.5)
  const [preset, setPreset] = useState<TerrainStylePreset>('alpine')
  const style = useMemo(() => terrainStyle(look), [look])
  // A new preset is a new material factory: the terrain reloads its tiles with it.
  const createTerrainMaterial = useTerrainStyle({ color: preset })

  return (
    <ExampleShell
      title="Terrain and relief"
      description="Elevation tiles build the terrain and shade it: colour relief by height and hillshade. Exaggerate the heights to read the landscape."
      camera={MOUNTAINS[0]!.view}
      onEarth={setEarth}
      exaggeration={exaggeration}
      createTerrainMaterial={createTerrainMaterial}
      terrainKey={preset}
      terrain={<RasterDemSource url={elevationTilesUrl} encoding="terrarium" maximumZoom={useFixtures ? 12 : 15} attribution={elevationAttribution} />}
      panel={
        <>
          <SelectControl
            label="Place"
            value={mountain.name}
            options={MOUNTAINS.map(place => ({ value: place.name, label: place.name }))}
            onValueChange={name => {
              const place = MOUNTAINS.find(candidate => candidate.name === name)!

              setMountain(place)
              flyToPlace(earth, place)
            }}
          />
          <SegmentedControl
            label="Shading"
            value={look}
            options={[
              { value: 'relief', label: 'Relief', name: 'Colour relief' },
              { value: 'map', label: 'Hillshade', name: 'Map and hillshade' },
              { value: 'stylized', label: 'Stylised', name: 'Stylised, no layers' },
            ]}
            onValueChange={setLook}
          />
          {look === 'stylized' ? (
            <SegmentedControl
              label="Style"
              value={preset}
              options={(Object.keys(TERRAIN_STYLE_PRESETS) as TerrainStylePreset[]).map(name => ({ value: name, label: name }))}
              onValueChange={setPreset}
            />
          ) : null}
          <SliderControl
            label="Exaggeration"
            value={exaggeration}
            min={1}
            max={3}
            step={0.1}
            onValueChange={setExaggeration}
            format={value => `${value.toFixed(1)}×`}
          />
        </>
      }
    >
      {style === null ? null : (
        <Imagery>
          <MapStyleSource style={style} />
        </Imagery>
      )}
    </ExampleShell>
  )
}
