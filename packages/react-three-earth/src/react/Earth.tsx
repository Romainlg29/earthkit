import { useFrame, useThree } from '@react-three/fiber/extension'
import { use, useCallback, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { WebGPURenderer } from 'three/webgpu'

import { EarthContext, usePointerElement } from './context.js'
import { markConnected, markDisconnected } from './earthConnection.js'
import { RenderPipelineClaimContext, RenderPipelineHost } from './RenderPipeline.js'

export interface EarthProps {
  /**
   * Whether `<Earth>` sets the canvas's render pipeline for plugins' render passes (`earth.renderPasses`)
   * while no `<Atmosphere>` or `<EarthRenderPipelineHost>` does, and only while passes are registered. False
   * leaves the pipeline to the app's own `useRenderPipeline`, which then builds the passes with an
   * `EarthRenderPipeline` (or calls `useClaimRenderPipeline()` from that component instead). Default: true.
   */
  renderPipeline?: boolean
  children?: ReactNode
}

/**
 * The map's root inside `<Canvas>`: connects the `<EarthProvider>`'s instance to the canvas's renderer, scene, pointer
 * and frame loop. Its children render in the scene's own frame, which is Earth-centred, Earth-fixed (ECEF) metres.
 * Throws outside an `<EarthProvider>`.
 *
 * Everything else (`<Terrain>`, `<Imagery>`, `<Atmosphere>`, `<EarthControls>`) goes inside it.
 * @example
 * <EarthProvider>
 *   <Canvas>
 *     <Earth>
 *       <Terrain>…</Terrain>
 *     </Earth>
 *   </Canvas>
 * </EarthProvider>
 */
export const Earth = ({ renderPipeline = true, children }: EarthProps) => {
  const earth = use(EarthContext)
  if (earth === null) throw new Error('<Earth> must sit inside <EarthProvider>, outside <Canvas>: wrap the canvas in <EarthProvider>.')
  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer
  const scene = useThree(state => state.scene)
  const invalidate = useThree(state => state.invalidate)
  const domElement = usePointerElement()
  const canvas = useThree(state => state.renderer.domElement) as HTMLElement

  useLayoutEffect(() => {
    earth.connect(renderer)
    scene.add(earth)
    markConnected(earth)
    return () => {
      scene.remove(earth)
      markDisconnected(earth)
    }
  }, [earth, renderer, scene])

  useLayoutEffect(() => {
    // `click`, `doubleclick`, `contextmenu` and `pointermove`, with the position on Earth.
    earth.attachPointerEvents(domElement, { canvas })
    return () => earth.detachPointerEvents()
  }, [earth, domElement, canvas])

  useLayoutEffect(() => {
    // With frameloop="demand", changes made between frames (earth.camera.jumpTo, flyTo) still get drawn.
    const listener = () => invalidate()
    earth.addEventListener('framerequest', listener)
    return () => earth.removeEventListener('framerequest', listener)
  }, [earth, invalidate])

  // Without an <Atmosphere> (or another claimant) in charge of the render pipeline, render passes still need
  // one: host it here, only while passes are registered (otherwise R3F renders the scene directly, as before).
  const [renderPipelineClaims, setRenderPipelineClaims] = useState(0)
  const claimRenderPipeline = useCallback(() => {
    setRenderPipelineClaims(count => count + 1)
    return () => setRenderPipelineClaims(count => count - 1)
  }, [])
  const subscribeRenderPasses = useCallback((listener: () => void) => earth.renderPasses.subscribe(listener), [earth])
  const renderPassCount = useSyncExternalStore(subscribeRenderPasses, () => earth.renderPasses.size)

  useFrame(
    ({ camera, invalidate }, deltaSeconds) => {
      // With frameloop="demand", a morph or a camera animation still gets every frame it needs.
      if (earth.update(camera, renderer, deltaSeconds)) invalidate()
    },
    { id: 'earth:update', phase: 'update' },
  )

  return (
    <RenderPipelineClaimContext value={claimRenderPipeline}>
      {children}
      {renderPipeline && renderPipelineClaims === 0 && renderPassCount > 0 ? <RenderPipelineHost /> : null}
    </RenderPipelineClaimContext>
  )
}
