import { useRenderPipeline } from '@react-three/tsl'
import { createContext, use, useLayoutEffect, type ReactNode } from 'react'
import type { PassNode } from 'three/webgpu'

import { EarthRenderPipeline, type EarthRenderPipelineAntialiasing, type EarthRenderPipelineResolutionScale } from '../core/EarthRenderPipeline.js'
import { useEarth } from './context.js'
import { useInstance } from './useInstance.js'

/** @internal */
export const RenderPipelineContext = createContext<EarthRenderPipeline | null>(null)

/**
 * The `EarthRenderPipeline` of the nearest `<RenderPipeline>`, for a component that composes its own passes with it.
 * Throws outside one.
 * @example
 * ```tsx
 * import { useEffect } from 'react'
 * import { useEarthRenderPipeline } from '@earthkit/globe/react'
 *
 * export const MyEffects = () => {
 *   const pipeline = useEarthRenderPipeline()
 *   useEffect(() => void pipeline.invalidate(), [pipeline])
 *   return null
 * }
 * ```
 */
export const useEarthRenderPipeline = (): EarthRenderPipeline => {
  const pipeline = use(RenderPipelineContext)

  if (pipeline === null) throw new Error('This component draws through the render pipeline: put it inside <RenderPipeline>, inside <Earth>.')

  return pipeline
}

/**
 * The props of `<RenderPipeline>`: antialiasing, dithering, the render scale and the effects inside it.
 */
export interface RenderPipelineProps {
  /** Edge antialiasing, last in the `display` stage, while an `<Atmosphere>` is inside. Default: `'fxaa'`. */
  antialiasing?: EarthRenderPipelineAntialiasing
  /** Noise against banding in smooth skies, while an `<Atmosphere>` is inside. Default: true. */
  dithering?: boolean
  /**
   * The share of the canvas's width and height the 3D scene is drawn at, in (0, 1], or `'auto'` to lower it (to 0.6 at the
   * least) while frames are slower than the display's refresh, for phones and integrated GPUs. Read the scale drawn now from
   * `useEarthRenderPipeline().currentResolutionScale`. Default: 1.
   */
  resolutionScale?: EarthRenderPipelineResolutionScale
  /** An `<Atmosphere>` and screen effects (`<Bloom>`, `<Precipitation>`, `<Effect>`) join the pipeline by being inside it. */
  children?: ReactNode
}

/**
 * The canvas's one render pipeline: it plugs a vanilla `EarthRenderPipeline` into R3F's `useRenderPipeline`, which owns the
 * pipeline and the scene pass. An `<Atmosphere>` inside it is composited (aerial perspective and sky), and screen effects
 * inside it register their passes; without `<RenderPipeline>` R3F renders the scene directly. An app that sets the
 * pipeline's output itself (its own `useRenderPipeline`) leaves `<RenderPipeline>` out and nests nothing in it.
 * @example
 * ```tsx
 * import { Atmosphere, Earth, RenderPipeline } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <Earth>
 *     <RenderPipeline antialiasing="fxaa" resolutionScale="auto">
 *       <Atmosphere />
 *     </RenderPipeline>
 *   </Earth>
 * )
 * ```
 */
export const RenderPipeline = ({ antialiasing = 'fxaa', dithering = true, resolutionScale = 1, children }: RenderPipelineProps) => {
  const earth = useEarth()
  // Freed one task after unmounting: `useRenderPipeline` releases the pipeline then and may render it until it does, and a render
  // after `dispose` would allocate FXAA's targets again and leak them.
  const pipeline = useInstance(
    () => new EarthRenderPipeline(earth, { antialiasing, dithering, resolutionScale }),
    [earth],
    unmounted => void setTimeout(() => unmounted.dispose()),
  )

  // Runs again when the scene or the camera changes, with a new scene pass.
  const { rebuild } = useRenderPipeline(({ renderPipeline, passes, camera }) => {
    pipeline.attach(renderPipeline, passes.scenePass as unknown as PassNode, camera)
  })

  useLayoutEffect(() => {
    pipeline.antialiasing = antialiasing
    pipeline.dithering = dithering
    pipeline.resolutionScale = resolutionScale
  }, [pipeline, antialiasing, dithering, resolutionScale])

  useLayoutEffect(() => {
    // Under StrictMode the set-up runs again without the pipeline callback: rebuild through it.
    if (!pipeline.isAttached) rebuild()

    return () => pipeline.detach()
  }, [pipeline, rebuild])

  return <RenderPipelineContext value={pipeline}>{children}</RenderPipelineContext>
}
