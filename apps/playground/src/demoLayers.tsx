import type { ElevatedTuple, Earth as EarthImpl, MapStyleSource as MapStyleSourceImpl, RenderedFeature, ViewMode } from '@earthkit/globe'
import { setCameraView } from '@earthkit/globe'
import { StyleLayer, useEarth, useEarthFrame } from '@earthkit/globe/react'
import { useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useState } from 'react'

import { SdfShape } from './sdf/SdfShape'
import { beacon, params, readCameraView, rootStyle, sdfShapesPlugin, useFixtures } from './demoParams'

declare global {
  interface Window {
    earth?: EarthImpl
    setView?: (view: ViewMode) => void
    setExaggeration?: (exaggeration: number) => void
    camera?: import('three').Camera
    /** The canvas renderer, for scripts that resolve GPU timestamps themselves (`?timestamps`). */
    renderer?: import('three/webgpu').WebGPURenderer
    mapStyleSource?: MapStyleSourceImpl | null
    videoSource?: import('@earthkit/globe').VideoSource | null
    styleImagesMissing?: string[]
    layerClicks?: RenderedFeature[][]
    hoveredFeatures?: RenderedFeature[]
  }
}

export const InitialView = () => {
  const camera = useThree(state => state.camera)
  const renderer = useThree(state => state.renderer) as unknown as import('three/webgpu').WebGPURenderer
  const earth = useEarth()

  useLayoutEffect(() => {
    window.renderer = renderer
    // `?terrain=style` without `?camera`: the style's root view places the camera.
    if (rootStyle === undefined || params.has('camera')) setCameraView(camera, readCameraView())

    window.earth = earth // agents and tests read earth.inspect()
    window.camera = camera
  }, [camera, earth, renderer])

  return null
}

/** The `?glow` layers: custom style layer types from the example plugins, at their place in the fixture style. */
export const StyleLayerTypeExamples = () => {
  return (
    <>
      <StyleLayer<'striped-fill'>
        id="lake-stripes"
        type="striped-fill"
        source="fixture"
        sourceLayer="water"
        paint={{ 'striped-fill-color': '#2f7fd8', 'striped-fill-stripe-color': '#9fd0ff', 'striped-fill-stripe-width-pixels': 5 }}
        beforeId="road-casing"
      />
      <StyleLayer<'sdf-glow'>
        id="road-glow"
        type="sdf-glow"
        source="fixture"
        sourceLayer="roads"
        filter={['==', ['get', 'class'], 'primary']}
        paint={{ 'sdf-glow-color': '#ff2bd6', 'sdf-glow-radius-pixels': 28 }}
        beforeId="road-casing"
      />
    </>
  )
}

/** The `?hover` layer: lakes turn pink under the pointer (feature-state set by `hoverState` of a layer). */
export const HoverLayer = () => {
  return (
    <StyleLayer
      id="water-hover"
      type="fill"
      source="fixture"
      sourceLayer="water"
      paint={{ 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#e0457b', 'rgba(0, 0, 0, 0)'] }}
      beforeId="road-casing"
    />
  )
}

/** The `?hover` interactions: hover state on lakes, a pointer over lakes and roads, clicks logged. */
export const FeatureInteractions = () => {
  const earth = useEarth()

  // Layers of the style document have no <StyleLayer> to carry props, so they use the vanilla layer events.
  useEffect(() => {
    const { layerEvents } = earth
    const removals = [
      layerEvents.addHoverState(['water']),
      layerEvents.addCursor(['water', 'road']),
      layerEvents.addEventListener('click', event => (window.layerClicks ??= []).push(event.features), {
        layers: ['water', 'road', 'road-label', 'place-label'],
      }),
      layerEvents.addEventListener('pointerenter', event => void (window.hoveredFeatures = event.features), { layers: ['water'] }),
      layerEvents.addEventListener('pointerleave', () => void (window.hoveredFeatures = []), { layers: ['water'] }),
    ]

    return () => removals.forEach(remove => remove())
  }, [earth])

  return null
}

/**
 * The `?sdf` scene: a beacon on the peak (3900 m at -90°, 0° with fixtures, Fuji otherwise), its lower half in
 * the mountain, and a ring above it.
 */
export const SdfShapes = () => {
  const peak: ElevatedTuple = useFixtures ? [-90, 0, 3900] : [138.7274, 35.3606, 3776]

  return <SdfShape plugin={sdfShapesPlugin} position={peak} halfSizeMeters={[480, 480, 1000]} distanceFunction={beacon} color="#ff5a1f" />
}

/** Plain lights for the atmosphere-off check, faded out on the flat map like the atmosphere's sun. */
export const PlainLights = () => {
  const [lights] = useState(() => ({ ambient: { current: null as { intensity: number } | null }, sun: { current: null as { intensity: number } | null } }))

  useEarthFrame(earth => {
    const lit = 1 - earth.view.morph

    if (lights.ambient.current) lights.ambient.current.intensity = 0.6 * lit

    if (lights.sun.current) lights.sun.current.intensity = 2 * lit
  })

  return (
    <>
      <ambientLight ref={lights.ambient as never} intensity={0.6} />
      <directionalLight ref={lights.sun as never} position={[1e7, 0, 1e7]} intensity={2} />
    </>
  )
}

/** How the atmosphere's lookup textures were made, for reading timings off a phone. */
export const AtmosphereStatus = () => {
  const [text, setText] = useState('')

  useEffect(() => {
    const startMilliseconds = performance.now()
    const interval = setInterval(() => {
      const atmosphere = window.earth?.inspect().atmosphere

      if (atmosphere == null) return setText('')

      if (!atmosphere.ready) return setText(`Atmosphere: generating… ${((performance.now() - startMilliseconds) / 1000).toFixed(0)} s`)

      const seconds = ((atmosphere.generationTimeMilliseconds ?? 0) / 1000).toFixed(2)

      setText(`Atmosphere: ${atmosphere.loadedFromCache ? 'loaded from cache' : 'generated'} in ${seconds} s, ${atmosphere.generationFrames} frames`)
      clearInterval(interval)
    }, 250)

    return () => clearInterval(interval)
  }, [])

  return text === '' ? null : <div style={{ position: 'absolute', bottom: 8, left: 8, opacity: 0.8 }}>{text}</div>
}
