import { useRenderPipeline } from '@react-three/tsl'
import { createContext, use, useLayoutEffect } from 'react'
import type { PassNode } from 'three/webgpu'

import type { Atmosphere } from '../core/Atmosphere.js'
import { EarthRenderPipeline, type EarthRenderPipelineAntialiasing } from '../core/EarthRenderPipeline.js'
import { useEarth } from './context.js'
import { useInstance } from './useInstance.js'

/**
 * Lets a child of `<Earth>` take charge of the canvas's render pipeline. Returns a function that gives the
 * charge back. While nobody holds it, `<Earth>` hosts a pipeline once render passes are registered.
 */
export const RenderPipelineClaimContext = createContext<(() => () => void) | null>(null)

/**
 * Tells the nearest `<Earth>` that this component sets the canvas's render pipeline (its own
 * `useRenderPipeline`), so `<Earth>` never hosts one for plugins' render passes. Build the passes into yours
 * with an `EarthRenderPipeline`, or they do not run. `<Atmosphere>` and `<EarthRenderPipelineHost>` claim
 * the pipeline themselves.
 * @example
 * function MyEffects() {
 *   useClaimRenderPipeline()
 *   useRenderPipeline(({ renderPipeline, passes }) => { … })
 *   return null
 * }
 */
export const useClaimRenderPipeline = (): void => {
  const claimRenderPipeline = use(RenderPipelineClaimContext)
  useLayoutEffect(() => claimRenderPipeline?.(), [claimRenderPipeline])
}

export interface EarthRenderPipelineHostProps {
  /** Composited in the `radiance` stage. Default: null. */
  atmosphere?: Atmosphere | null
  antialiasing?: EarthRenderPipelineAntialiasing
  /** Noise against banding in smooth skies, while an atmosphere is composited. Default: true. */
  dithering?: boolean
}

/**
 * Plugs a vanilla `EarthRenderPipeline` into R3F's render pipeline: `useRenderPipeline` owns the pipeline and
 * the scene pass, and the earth pipeline builds the output node from the pass's colour and depth, with the
 * render passes plugins register. Claims the pipeline, so `<Earth>` does not host a second one.
 */
export const EarthRenderPipelineHost = (props: EarthRenderPipelineHostProps) => {
  useClaimRenderPipeline()
  return <RenderPipelineHost {...props} />
}

/** `EarthRenderPipelineHost` without the claim: `<Earth>` hosts this one while nobody else holds the pipeline. */
export const RenderPipelineHost = ({ atmosphere = null, antialiasing = 'fxaa', dithering = true }: EarthRenderPipelineHostProps) => {
  const earth = useEarth()
  // Freed one task after unmounting: `useRenderPipeline` releases the pipeline then and may render it until it does, and a render
  // after `dispose` would allocate FXAA's targets again and leak them.
  const pipeline = useInstance(() => new EarthRenderPipeline(earth, { atmosphere, antialiasing, dithering }), [earth], unmounted => void setTimeout(() => unmounted.dispose()))

  // Runs again when the scene or the camera changes, with a new scene pass.
  const { rebuild } = useRenderPipeline(({ renderPipeline, passes, camera }) => {
    pipeline.attach(renderPipeline, passes.scenePass as unknown as PassNode, camera)
  })

  useLayoutEffect(() => {
    pipeline.atmosphere = atmosphere
    pipeline.antialiasing = antialiasing
    pipeline.dithering = dithering
  }, [pipeline, atmosphere, antialiasing, dithering])

  useLayoutEffect(() => {
    // Under StrictMode the set-up runs again without the pipeline callback: rebuild through it.
    if (!pipeline.isAttached) rebuild()
    return () => pipeline.detach()
  }, [pipeline, rebuild])

  return null
}
