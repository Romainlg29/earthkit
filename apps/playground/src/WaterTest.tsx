// Water mask test (`?test=water`): the terrain painted red on land and blue on water from `terrainWaterMask`, unlit, on
// the water fixture (the fixture ridges with the sea left in). `?terrain=dem` builds it from Terrarium tiles (water from
// elevation, seafloor drawn at sea level); otherwise from quantized-mesh tiles (water from their `watermask` extension).
// `?camera=` as in the map demo; `?view=2d` lays it on the flat map. `?shade=glossy` lights it under the atmosphere instead
// (`?date=`), the water a smooth dark sea that reflects the sky, the land matte; `?shade=matte` makes the sea matte too.
// `?shade=water` lights it under the atmosphere with `<Water>` from `@earthkit/water` on the land's material
// (`?preset=` a water preset, `?wind=` its wind in m/s, `?quality=` its quality: `high` draws the wave mesh in software too, `?bathymetry` its seafloor from the water
// fixture's Terrarium tiles, `?seafloorFromShore=0` no seafloor sloping from the shore). `?atmosphereBudget=<milliseconds>`
// (or Infinity) sets the GPU time per frame spent generating the atmosphere, as in the map demo.
import { Canvas, useThree } from '@react-three/fiber'
import { setCameraView, type Earth as EarthImpl, type ViewMode } from '@earthkit/globe'
import { terrainWaterMask } from '@earthkit/globe/nodes'
import {
  Atmosphere,
  Earth,
  EarthProvider,
  QuantizedMeshSource,
  QuantizedMeshWaterMask,
  RasterDemSource,
  RenderPipeline,
  Terrain,
  useEarth,
} from '@earthkit/globe/react'
import { useWater, Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
import type { WaterPreset, WaterQuality } from '@earthkit/water'
import { useEffect, useLayoutEffect } from 'react'
import { color, float, mix } from 'three/tsl'
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu'

const params = new URLSearchParams(location.search)
const fromElevation = params.get('terrain') === 'dem'
const view: ViewMode = params.get('view') === '2d' ? '2d' : '3d'
const [longitudeDegrees, latitudeDegrees, heightMeters, distanceMeters, headingDegrees, pitchDegrees] = [-90, 0, 0, 400_000, 0, -90].map((fallback, index) => {
  const value = Number.parseFloat(params.get('camera')?.split(',')[index] ?? '')

  return Number.isFinite(value) ? value : fallback
}) as [number, number, number, number, number, number]

const shade = params.get('shade')
const requestedDate = new Date(params.get('date') ?? '2026-06-21T10:00:00Z')
const atmosphereBudget = params.has('atmosphereBudget') ? Number(params.get('atmosphereBudget')) : undefined

const waterColor = mix(color('#ff0000'), color('#0000ff'), terrainWaterMask)
const litColor = mix(color('#5d7f4a'), color('#08243d'), terrainWaterMask)
const litRoughness = shade === 'water' ? float(1) : mix(float(1), float(shade === 'glossy' ? 0.05 : 1), terrainWaterMask)
const litLand = color('#5d7f4a')
const waterPreset = (params.get('preset') ?? 'breeze') as WaterPreset
const windParameter = Number.parseFloat(params.get('wind') ?? '')
const windSpeedMetersPerSecond = Number.isFinite(windParameter) ? windParameter : undefined
const waterQuality = (params.get('quality') ?? 'auto') as WaterQuality | 'auto'
const bathymetry = params.has('bathymetry')
  ? { url: `${location.origin}${import.meta.env.BASE_URL}fixtures/dem/{z}/{x}/{y}.png?water`, encoding: 'terrarium' as const, maximumZoom: 12 }
  : null
const material = () => {
  if (shade !== null) {
    const material = new MeshStandardNodeMaterial({ metalness: 0 })

    material.colorNode = shade === 'water' ? litLand : litColor
    material.roughnessNode = litRoughness

    return material
  }

  const material = new MeshBasicNodeMaterial()

  material.colorNode = waterColor

  return material
}

declare global {
  interface Window {
    earth?: EarthImpl
  }
}

const InitialView = () => {
  const camera = useThree(state => state.camera)
  const earth = useEarth()

  useLayoutEffect(() => {
    setCameraView(camera, { center: [longitudeDegrees, latitudeDegrees, heightMeters], distanceMeters, headingDegrees, pitchDegrees })
    window.earth = earth
  }, [camera, earth])

  return null
}

/** The browser checks read the sea from `window.water`. */
const ExposeWater = () => {
  const water = useWater()

  useEffect(() => {
    ;(window as { water?: unknown }).water = water

    return () => {
      ;(window as { water?: unknown }).water = undefined
    }
  }, [water])

  return null
}

export const WaterTest = () => {
  return (
    <EarthProvider view={view} date={requestedDate}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: params.has('webgl') }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={1}>
        <Earth>
          <InitialView />
          {shade !== null ? (
            <RenderPipeline>
              <Atmosphere generationBudgetMillisecondsPerFrame={atmosphereBudget} />
            </RenderPipeline>
          ) : null}
          {shade === 'water' ? (
            <Water preset={waterPreset} windSpeedMetersPerSecond={windSpeedMetersPerSecond} quality={waterQuality} bathymetry={bathymetry}>
              <ExposeWater />
              {waterPreset === 'map' ? null : <WaterWaves />}
              <WaterWaveMesh />
              {params.get('seafloorFromShore') === '0' ? null : <WaterSeafloor />}
            </Water>
          ) : null}
          <Terrain material={material}>
            {fromElevation ? (
              <RasterDemSource
                url={`${import.meta.env.BASE_URL}fixtures/dem/{z}/{x}/{y}.png?water`}
                encoding="terrarium"
                maximumZoom={12}
                flattenBelowSeaLevel
              />
            ) : (
              <QuantizedMeshSource url={`${import.meta.env.BASE_URL}fixtures/terrain-water/`}>
                <QuantizedMeshWaterMask />
              </QuantizedMeshSource>
            )}
          </Terrain>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
