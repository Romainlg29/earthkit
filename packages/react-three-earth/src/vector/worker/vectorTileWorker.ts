/// <reference lib="webworker" />
// The vector tile worker: loads one MapLibre style and tessellates its tiles off the main thread.
import type { WorkerRequest } from './types.js'
import { VectorTileWorkerHost } from './vectorTileWorkerHost.js'

const scope = self as unknown as DedicatedWorkerGlobalScope
const host = new VectorTileWorkerHost(scope)

scope.onmessage = ({ data }: MessageEvent<WorkerRequest>) => host.receive(data)
