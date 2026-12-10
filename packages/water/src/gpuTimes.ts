import type { ComputeNode, WebGPURenderer } from 'three/webgpu'

/**
 * The sea's GPU time per pass, milliseconds, as last measured: null until measured, which needs the renderer created
 * with `trackTimestamp: true` on a device with timestamp queries (WebGPU's `timestamp-query`, often missing on phones).
 * A pass that runs now and then (the depth cache) keeps its last time.
 */
export interface WaterGpuTimes {
  /** The waves' FFT, foam and slopes: every simulation step. */
  waveFieldMilliseconds: number | null
  /** The depth cache's shore pass: when the camera moves far enough or tiles change. */
  depthCacheMilliseconds: number | null
  /** One frame's iterations of the surf's refraction (`WaveSurfRefraction`): for a few frames after each redraw of the depth cache. */
  surfRefractionMilliseconds: number | null
  /** The wave probes (buoyancy), summed. */
  probesMilliseconds: number | null
  /** One step of the interactive waves (boats' wakes, `createWavePressure`), while they run. */
  interactionMilliseconds: number | null
}

/** GPU timestamps are read back this often, in frames: each read maps a buffer. */
export const WATER_GPU_TIME_RESOLVE_FRAMES = 30

interface TimestampPools {
  backend?: { trackTimestamp?: boolean; timestampQueryPool?: { compute?: { timestamps?: Map<string, number> } | null } }
}

/**
 * True when the renderer records GPU timestamps (`trackTimestamp: true` and a device that supports them). Without them
 * `computeGroupMilliseconds` and `Water.gpuTimes` stay null.
 *
 * @example
 * ```ts
 * import { tracksGpuTimestamps } from '@earthkit/water'
 * import type { WebGPURenderer } from 'three/webgpu'
 *
 * declare const renderer: WebGPURenderer
 * const measurable = tracksGpuTimestamps(renderer)
 * ```
 */
export const tracksGpuTimestamps = (renderer: WebGPURenderer): boolean => {
  return (renderer as unknown as TimestampPools).backend?.trackTimestamp === true
}

/**
 * The GPU time of the last frame that ran this group of compute nodes (as passed to one `renderer.compute` call),
 * milliseconds, from the timestamps three resolved last; summed when the group ran several times in that frame. Null
 * when none was resolved. Reads three r187's private timestamp pool, whose keys are `c:<call>:<node ids>:f<frame>`.
 *
 * @example
 * ```ts
 * import { computeGroupMilliseconds } from '@earthkit/water'
 * import type { ComputeNode, WebGPURenderer } from 'three/webgpu'
 *
 * declare const renderer: WebGPURenderer
 * declare const nodes: readonly ComputeNode[]
 * const milliseconds = computeGroupMilliseconds(renderer, nodes)
 * ```
 */
export const computeGroupMilliseconds = (renderer: WebGPURenderer, nodes: ComputeNode | readonly ComputeNode[]): number | null => {
  const timestamps = (renderer as unknown as TimestampPools).backend?.timestampQueryPool?.compute?.timestamps

  if (timestamps === undefined) return null

  const ids = Array.isArray(nodes) ? (nodes as readonly ComputeNode[]).map(node => node.id).join(',') : String((nodes as ComputeNode).id)
  const marker = `:${ids}:f`
  let lastFrame = -1
  let milliseconds = 0

  for (const [uid, duration] of timestamps) {
    const at = uid.lastIndexOf(marker)

    if (at < 0 || !uid.startsWith('c:') || uid.indexOf(':', 2) !== at) continue

    const frame = Number(uid.slice(at + marker.length))

    if (frame > lastFrame) {
      lastFrame = frame
      milliseconds = 0
    }

    if (frame === lastFrame) milliseconds += duration
  }

  return lastFrame < 0 ? null : milliseconds
}
