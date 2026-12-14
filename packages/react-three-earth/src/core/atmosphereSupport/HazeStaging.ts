import type { AtmosphereContext } from '../../atmosphere/AtmosphereContext.js'
import { AtmosphereModel } from '../../atmosphere/AtmosphereModel.js'
import type { AtmosphereParameters } from '../../atmosphere/AtmosphereParameters.js'
import { AtmosphereTextures } from '../../atmosphere/AtmosphereTextures.js'
import { copyHaze, copyParameters, type Haze } from './hazeParameters.js'

/** The second set of textures that loads aside, with its own haze. */
interface StagingSet {
  parameters: AtmosphereParameters
  model: AtmosphereModel
  textures: AtmosphereTextures
}

/**
 * A haze from `Atmosphere.setParameters` waiting for its textures, and the set they load into aside
 * (`AtmosphereReloadOptions.keepSky`).
 *
 * @internal
 */
export class HazeStaging {
  /** The haze that waits for its textures, loading aside; null once they are in. */
  pending: Haze | null = null
  /** The set that loads aside; only while it loads. */
  set: StagingSet | null = null

  constructor(protected readonly context: AtmosphereContext) {}

  /** Keeps a copy of the parameters' haze as the one to wait for. */
  wait(parameters: AtmosphereParameters): void {
    const haze = {} as Haze

    copyHaze(parameters, haze)
    this.pending = haze
  }

  /** Puts the waiting haze into the parameters and the uniforms (`AtmosphereModel.updateHaze`). */
  applyPending(): void {
    const haze = this.pending

    if (haze === null) return

    this.pending = null
    copyHaze(haze, this.context.parameters)
    this.context.model.updateHaze()
    this.context.standInSky?.updateHaze()
  }

  /** Lets the staging set go, once its write to the cache (reading it back) has settled. */
  release(): void {
    const staging = this.set

    if (staging === null) return

    this.set = null
    void (staging.textures.storing ?? Promise.resolve()).finally(() => staging.textures.dispose())
  }

  /** The staging set, made or reused, set up for the haze to come. */
  prepare(): StagingSet {
    const live = this.context

    this.set ??= createStagingSet(live.parameters)
    const { parameters, model, textures } = this.set

    copyHaze(this.pending ?? live.parameters, parameters)
    model.updateHaze()
    model.hardwareFiltering = live.model.hardwareFiltering
    textures.setHardwareFiltering(live.model.hardwareFiltering)
    textures.budgetMillisecondsPerFrame = live.textures.budgetMillisecondsPerFrame
    textures.untimedUnitsPerFrame = live.textures.untimedUnitsPerFrame
    textures.maximumGpuWaitMilliseconds = live.textures.maximumGpuWaitMilliseconds

    return this.set
  }
}

const createStagingSet = (liveParameters: AtmosphereParameters): StagingSet => {
  const parameters = copyParameters(liveParameters)
  const model = new AtmosphereModel(parameters)

  return { parameters, model, textures: new AtmosphereTextures(model) }
}
