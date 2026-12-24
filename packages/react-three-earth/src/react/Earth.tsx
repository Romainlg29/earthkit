import { useStore, useThree } from '@react-three/fiber/extension'
import { use, useLayoutEffect, type ReactNode } from 'react'
import type { WebGPURenderer } from 'three/webgpu'

import { EarthContext, usePointerElement } from './context.js'
import { markConnected, markDisconnected } from './earthConnection.js'
import { useFrameJob } from './useFrameJob.js'

/**
 * The props of `<Earth>`: the children that join the map.
 */
export interface EarthProps {
  children?: ReactNode
}

/**
 * The map's root inside `<Canvas>`: connects the `<EarthProvider>`'s instance to the canvas's renderer, scene, pointer
 * and frame loop. Its children render in the scene's own frame, which is Earth-centred, Earth-fixed (ECEF) metres.
 * Throws outside an `<EarthProvider>`.
 *
 * Everything else (`<Terrain>`, `<Imagery>`, `<RenderPipeline>`, `<EarthControls>`) goes inside it.
 * @example
 * ```tsx
 * import { Canvas } from '@react-three/fiber'
 * import { Earth, EarthProvider, Terrain } from '@earthkit/globe/react'
 *
 * export const Example = () => (
 *   <EarthProvider>
 *     <Canvas>
 *       <Earth>
 *         <Terrain>…</Terrain>
 *       </Earth>
 *     </Canvas>
 *   </EarthProvider>
 * )
 * ```
 */
export const Earth = ({ children }: EarthProps) => {
  const earth = use(EarthContext)

  if (earth === null) throw new Error('<Earth> must sit inside <EarthProvider>, outside <Canvas>: wrap the canvas in <EarthProvider>.')

  const renderer = useThree(state => state.renderer) as unknown as WebGPURenderer
  const store = useStore()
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

  useFrameJob(
    deltaSeconds => {
      // With frameloop="demand", a morph or a camera animation still gets every frame it needs.
      if (earth.update(store.getState().camera, renderer, deltaSeconds)) invalidate()
    },
    { id: 'earth:update', phase: 'update' },
  )

  return children
}
