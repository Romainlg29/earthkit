import type { Anchor, Earth as EarthImpl, MapStyleSource as MapStyleSourceImpl } from '@earthkit/globe'
import type { ScatterDensityMap } from '@earthkit/scatter'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { Scatter as ScatterImpl } from '@earthkit/scatter'
import { Scatter, ScatterContactShadow, ScatterFeatureSource, ScatterGroundTint, ScatterWindSway } from '@earthkit/scatter/react'
import { useMemo, useState } from 'react'

import { SliderControl, SwitchControl } from './controls'
import { ExampleShell } from './ExampleShell'
import { PlaceSelect } from './PlaceSelect'
import {
  BROADLEAF_LEVELS,
  BROADLEAF_MATERIAL,
  BROADLEAF_RULES,
  CANOPY_SCALE,
  CONIFER_LEVELS,
  CONIFER_MATERIAL,
  FOREST_FILTER,
  FOREST_PROPERTIES,
  MATERIAL,
  OBJECTS,
  ROCK_RULES,
  ROCKS,
  VIEWS,
} from './scatterData'
import { useDensityMap, useLanduseStyle, useScatterWindow, useTerraceModel } from './scatterHooks'

interface PanelState {
  showTrees: boolean
  showRocks: boolean
  fromMap: boolean
  fromFeatures: boolean
  onModel: boolean
  density: number
  patchCoverage: number
  maximumDistanceMeters: number
}

interface ScatterPanelProps {
  earth: EarthImpl | null
  state: PanelState
  onChange: (changes: Partial<PanelState>) => void
}

/** The place, the switches for what to show and where the woods come from, and the density sliders. */
const ScatterPanel = ({ earth, state, onChange }: ScatterPanelProps) => {
  return (
    <>
      <PlaceSelect label="Place" places={VIEWS} earth={earth} />
      <SwitchControl label="Trees" checked={state.showTrees} onCheckedChange={showTrees => onChange({ showTrees })} />
      <SwitchControl label="Rocks" checked={state.showRocks} onCheckedChange={showRocks => onChange({ showRocks })} />
      <SwitchControl label="Woods from a map" checked={state.fromMap} onCheckedChange={fromMap => onChange({ fromMap })} />
      <SwitchControl label="Woods from map features" checked={state.fromFeatures} onCheckedChange={fromFeatures => onChange({ fromFeatures })} />
      <SwitchControl label="On a model" checked={state.onModel} onCheckedChange={onModel => onChange({ onModel })} />
      <SliderControl label="Density" value={state.density} min={0} max={1} step={0.05} onValueChange={density => onChange({ density })} format={percent} />
      <SliderControl
        label="Woodland"
        value={state.patchCoverage}
        min={0}
        max={1}
        step={0.05}
        onValueChange={patchCoverage => onChange({ patchCoverage })}
        disabled={state.fromMap || state.fromFeatures}
        format={percent}
      />
      <SliderControl
        label="Draw distance"
        value={state.maximumDistanceMeters}
        min={1000}
        max={15_000}
        step={500}
        onValueChange={maximumDistanceMeters => onChange({ maximumDistanceMeters })}
        format={value => `${(value / 1000).toFixed(1)} km`}
      />
    </>
  )
}

const percent = (value: number) => `${Math.round(value * 100)} %`

interface ScatterTreesProps {
  state: PanelState
  model: Anchor | null
  densityMap: ScatterDensityMap | null
  mapStyleSource: MapStyleSourceImpl | null
  onConifers: (scatter: ScatterImpl | null) => void
  onBroadleaves: (scatter: ScatterImpl | null) => void
}

/** The conifers and the broadleaves, placed by the patches, a density map or the map's features. */
const ScatterTrees = ({ state, model, densityMap, mapStyleSource, onConifers, onBroadleaves }: ScatterTreesProps) => {
  const { density, patchCoverage, maximumDistanceMeters, fromFeatures } = state
  const featureSource = useMemo(() => (mapStyleSource === null ? undefined : { mapStyleSource, sourceId: 'landuse' }), [mapStyleSource])

  return (
    <>
      <Scatter
        ref={onConifers}
        name="conifers"
        geometry={OBJECTS.conifer}
        material={CONIFER_MATERIAL}
        levelsOfDetail={CONIFER_LEVELS}
        density={density}
        patchCoverage={patchCoverage}
        maximumDistanceMeters={maximumDistanceMeters}
        surface={model}
        {...(fromFeatures ? { scale: CANOPY_SCALE } : { densityMap })}
      >
        <ScatterGroundTint color="#1d3b22" />
        <ScatterContactShadow opacity={0.7} />
        <ScatterWindSway degrees={2.5} />
        {fromFeatures && featureSource !== undefined ? (
          <ScatterFeatureSource source={featureSource} filter={FOREST_FILTER} properties={FOREST_PROPERTIES} />
        ) : null}
      </Scatter>
      <Scatter
        ref={onBroadleaves}
        name="broadleaves"
        geometry={OBJECTS.broadleaf}
        material={BROADLEAF_MATERIAL}
        levelsOfDetail={BROADLEAF_LEVELS}
        {...BROADLEAF_RULES}
        density={density * 0.8}
        patchCoverage={patchCoverage * 0.7}
        maximumDistanceMeters={maximumDistanceMeters}
        surface={model}
        {...(fromFeatures ? {} : { densityMap })}
      >
        <ScatterGroundTint color="#34522a" />
        <ScatterContactShadow opacity={0.7} />
        <ScatterWindSway degrees={2.5} />
        {fromFeatures && featureSource !== undefined ? <ScatterFeatureSource source={featureSource} filter={FOREST_FILTER} weight={0.6} /> : null}
      </Scatter>
    </>
  )
}

/**
 * `?example=scatter`: `@earthkit/scatter` with the app's own objects and no data: conifer and broadleaf woods in patches
 * and boulders on steep ground, placed on the terrain by slope, elevation and procedural patches (the example's own rules), the same at every zoom, thinned with distance. "Woods from a map" (or `&density`)
 * places the trees from a forest mask instead of the patches; "Woods from map features" (or `&features`) inside the land
 * use polygons tagged `landuse=forest` of a GeoJSON source of the style, picked by a MapLibre filter; "On a model" (or `&surface`) on the app's own model, stepped
 * terraces anchored at the first place, instead of the terrain.
 */
export const ScatterExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [conifers, setConifers] = useState<ScatterImpl | null>(null)
  const [broadleaves, setBroadleaves] = useState<ScatterImpl | null>(null)
  const [rocks, setRocks] = useState<ScatterImpl | null>(null)
  const [state, setState] = useState<PanelState>(() => ({
    showTrees: true,
    showRocks: true,
    fromMap: new URLSearchParams(location.search).has('density'),
    fromFeatures: new URLSearchParams(location.search).has('features'),
    onModel: new URLSearchParams(location.search).has('surface'),
    density: 0.75,
    patchCoverage: 0.5,
    maximumDistanceMeters: 6000,
  }))
  const [mapStyleSource, setMapStyleSource] = useState<MapStyleSourceImpl | null>(null)
  const style = useLanduseStyle(state.fromFeatures)
  const densityMap = useDensityMap(state.fromMap)
  const model = useTerraceModel(earth, state.onModel)

  useScatterWindow(conifers, broadleaves, rocks)

  return (
    <ExampleShell
      title="Trees and rocks"
      description="Your own trees and boulders scattered on the terrain with no data: placed by slope, elevation and procedural patches, the same at every zoom, fewer far away."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      panel={<ScatterPanel earth={earth} state={state} onChange={changes => setState(previous => ({ ...previous, ...changes }))} />}
    >
      <Imagery>
        <MapStyleSource ref={setMapStyleSource} style={style} />
      </Imagery>
      {state.showTrees ? (
        <ScatterTrees
          state={state}
          model={model}
          densityMap={densityMap}
          mapStyleSource={mapStyleSource}
          onConifers={setConifers}
          onBroadleaves={setBroadleaves}
        />
      ) : null}
      {state.showRocks ? (
        <Scatter
          ref={setRocks}
          name="rocks"
          geometry={ROCKS}
          material={MATERIAL}
          {...ROCK_RULES}
          avoid={conifers && state.showTrees ? [{ scatter: conifers, distanceMeters: 0.5 }] : []}
        />
      ) : null}
    </ExampleShell>
  )
}
