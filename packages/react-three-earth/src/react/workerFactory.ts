import { useStableCallback } from './useStableCallback.js'

type WorkerFactory = (() => Worker) | null | undefined

/**
 * A `createWorker` that reads the latest function when a worker starts, and the way it is set (default, none or custom):
 * a new function with the same way never rebuilds the source, so an inline arrow function is free.
 */
export const useWorkerFactory = (createWorker: WorkerFactory): { factory: WorkerFactory; way: 'default' | 'none' | 'custom' } => {
  const latest = useStableCallback((): Worker => createWorker!())

  if (createWorker === undefined) return { factory: undefined, way: 'default' }

  return { factory: createWorker === null ? null : latest, way: createWorker === null ? 'none' : 'custom' }
}
