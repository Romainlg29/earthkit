import { useStore } from '@react-three/fiber/extension'
import { useLayoutEffect } from 'react'

import { useStableCallback } from './useStableCallback.js'

/** Where a job runs in React Three Fiber's frame: its id, its phase, and the jobs of that phase it comes before or after. */
export interface FrameJobOptions {
  id?: string
  phase: 'start' | 'update' | 'finish'
  before?: string
  after?: string
}

/**
 * `useFrame` for a job that needs only the frame's delta, in seconds: `useFrame` copies the canvas's whole state for each
 * callback on each frame, about 7 KB of garbage. Registers with the same scheduler, so ids and order work alike.
 *
 * @internal
 */
export const useFrameJob = (run: (deltaSeconds: number) => void, { id, phase, before, after }: FrameJobOptions): void => {
  const store = useStore()
  const runLatest = useStableCallback(run)

  useLayoutEffect(() => {
    const { scheduler, rootId } = store.getState().internal

    if (scheduler === null) throw new Error('The canvas has no frame loop yet: call `root.configure()` before `root.render()`.')

    return scheduler.register((_state, deltaSeconds) => runLatest(deltaSeconds), { id, rootId, phase, before, after })
  }, [store, runLatest, id, phase, before, after])
}
