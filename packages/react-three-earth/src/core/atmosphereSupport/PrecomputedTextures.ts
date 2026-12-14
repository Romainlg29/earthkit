import type { AtmosphereParameters } from '../../atmosphere/AtmosphereParameters.js'
import { createAtmosphereCacheKey, type AtmosphereTextureData } from '../../atmosphere/AtmosphereTextureCache.js'
import { readAtmosphereTextureFile } from '../../atmosphere/AtmosphereTextureFile.js'
import { isPlausible } from '../../atmosphere/AtmosphereTextures.js'

type PrecomputedSource = string | URL | ArrayBuffer

/**
 * An atmosphere's `precomputedTextures`: the file, the parameters it serves, and its bytes once downloaded.
 *
 * @internal
 */
export class PrecomputedTextures {
  /** `AtmosphereOptions.precomputedTextures`: loaded when generation starts and the cache does not hold the textures. */
  source: PrecomputedSource | null
  /**
   * The parameters (as a cache key) the file was given for: it serves only them, so after `setParameters` gives another
   * haze it is skipped without a download (and without a warning), until the haze returns.
   */
  key: string
  /** The bytes of a URL once downloaded, so that returning to its haze downloads nothing. */
  protected download: { source: string | URL; buffer: ArrayBuffer } | null = null

  constructor(source: PrecomputedSource | null, parameters: AtmosphereParameters) {
    this.source = source
    this.key = createAtmosphereCacheKey(parameters, true)
  }

  /** A new file, given for these parameters. */
  set(source: PrecomputedSource | null, parameters: AtmosphereParameters): void {
    this.source = source
    this.key = createAtmosphereCacheKey(parameters, true)
  }

  /** What loads the file for these parameters, or null when there is none or it was given for another haze. */
  loaderFor(parameters: AtmosphereParameters, signal: AbortSignal): (() => Promise<AtmosphereTextureData | null>) | null {
    const source = this.source

    if (source === null || this.key !== createAtmosphereCacheKey(parameters, true)) return null

    return () => this.load(source, signal, parameters)
  }

  /** The textures of `source` for these parameters, or null (with a warning saying why) when they cannot serve. */
  async load(source: PrecomputedSource, signal: AbortSignal, parameters: AtmosphereParameters): Promise<AtmosphereTextureData | null> {
    try {
      const data = await readAtmosphereTextureFile(await this.readBuffer(source, signal), parameters)

      return checkedTextureData(data)
    } catch (error) {
      if (!signal.aborted) console.warn('Atmosphere: precomputedTextures did not load; generating the textures instead.', error)
    }

    return null
  }

  protected async readBuffer(source: PrecomputedSource, signal: AbortSignal): Promise<ArrayBuffer> {
    if (typeof source !== 'string' && !(source instanceof URL)) return source

    const download = this.download

    if (download?.source === source) return download.buffer

    const response = await fetch(source, { signal })

    if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${String(source)}`)

    const buffer = await response.arrayBuffer()

    this.download = { source, buffer }

    return buffer
  }
}

/** The texture data read, or null with a warning saying why it cannot serve. */
const checkedTextureData = (data: Awaited<ReturnType<typeof readAtmosphereTextureFile>>): AtmosphereTextureData | null => {
  if (data === 'format') console.warn('Atmosphere: precomputedTextures is not a file from atmosphere.exportTextures(); generating the textures instead.')
  else if (data === 'decompression') {
    console.warn(
      'Atmosphere: this browser cannot decompress precomputedTextures (no DecompressionStream); generating the textures instead. Serve the file with Content-Encoding: gzip so the browser decompresses it.',
    )
  } else if (data === 'parameters') {
    console.warn(
      'Atmosphere: precomputedTextures were made for other parameters or another version of the library; generating the textures instead. Export them again with atmosphere.exportTextures().',
    )
  } else if (!isPlausible(data)) {
    console.warn(
      'Atmosphere: precomputedTextures hold values no sky can have (a failed export); generating the textures instead. Export them again on another device.',
    )
  } else return data

  return null
}
