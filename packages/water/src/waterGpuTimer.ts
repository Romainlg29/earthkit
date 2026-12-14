import type { WebGPURenderer } from 'three/webgpu'

import { computeGroupMilliseconds, tracksGpuTimestamps, WATER_GPU_TIME_RESOLVE_FRAMES, type WaterGpuTimes } from './gpuTimes.js'
import type { WaveInteraction } from './waves/WaveInteraction.js'
import type { WaveMesh } from './waves/WaveMesh.js'
import type { WaveProbePool } from './waves/WaveProbePool.js'
import type { WaveSurface } from './waves/WaveSurface.js'

const ignore = (): void => {}

/**
 * The sea's parts whose compute passes `WaterGpuTimer` measures.
 *
 * @internal
 */
export interface WaterGpuTimedParts {
  waveSurface: WaveSurface
  waveMesh: WaveMesh
  waveInteraction: WaveInteraction
  /** The probes' pool, made with the first probe. */
  probePool: () => WaveProbePool | null
}

/**
 * Reads the sea's compute passes' GPU times back now and then, when the renderer records them (`Water.gpuTimes`).
 *
 * @internal
 */
export class WaterGpuTimer {
  readonly times: WaterGpuTimes = {
    waveFieldMilliseconds: null,
    depthCacheMilliseconds: null,
    surfRefractionMilliseconds: null,
    probesMilliseconds: null,
    interactionMilliseconds: null,
  }

  protected readonly parts: WaterGpuTimedParts
  protected framesSinceRead = 0
  protected pending = false
  protected renderer: WebGPURenderer | null = null
  protected readonly onResolved = (): void => {
    if (this.renderer !== null) this.read(this.renderer)
  }

  protected readonly onSettled = (): void => {
    this.pending = false
  }

  constructor(parts: WaterGpuTimedParts) {
    this.parts = parts
  }

  /**
   * Starts a read of the GPU times every few frames, when the renderer records them; at most one read at a time.
   *
   * @hot
   */
  measure(renderer: WebGPURenderer): void {
    // Asking three without timestamp tracking logs a warning, so only ask when it records them.
    if (!tracksGpuTimestamps(renderer) || this.pending || ++this.framesSinceRead < WATER_GPU_TIME_RESOLVE_FRAMES) return

    this.framesSinceRead = 0
    this.pending = true
    this.renderer = renderer
    renderer.resolveTimestampsAsync('compute').then(this.onResolved).catch(ignore).finally(this.onSettled)
  }

  protected read(renderer: WebGPURenderer): void {
    const { times, parts } = this
    const field = parts.waveSurface.compute

    if (field !== null) times.waveFieldMilliseconds = computeGroupMilliseconds(renderer, field.computeNodes) ?? times.waveFieldMilliseconds

    times.depthCacheMilliseconds = computeGroupMilliseconds(renderer, parts.waveMesh.ground.computeNodes) ?? times.depthCacheMilliseconds
    times.surfRefractionMilliseconds = computeGroupMilliseconds(renderer, parts.waveMesh.refraction.computeNodes) ?? times.surfRefractionMilliseconds
    const interaction = parts.waveInteraction.computeNodes

    if (interaction.length > 0) times.interactionMilliseconds = computeGroupMilliseconds(renderer, interaction) ?? times.interactionMilliseconds

    const probes = parts.probePool()?.computeNode ?? null

    if (probes !== null) times.probesMilliseconds = computeGroupMilliseconds(renderer, probes) ?? times.probesMilliseconds
  }
}
