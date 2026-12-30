import type { StyleRoot } from '../../vector/styleRoot.js'
import type { Imagery } from '../Imagery.js'
import { RasterDemSource, type MapStyleSource } from '../sources.js'
import { Terrain } from '../Terrain.js'

/** The terrain built from a map style's root `terrain`, while the app sets none. */
interface StyleTerrain {
  source: MapStyleSource
  key: string
  terrain: Terrain
  removeFrameRequestListener: () => void
}

/** The style terrain the styles ask for now: the first style with a root `terrain`, keyed by its source. */
interface WantedTerrain {
  source: MapStyleSource
  key: string
  root: StyleRoot
}

/** The parts of an `Earth` its map styles' root properties read and change. */
export interface EarthStylesOptions {
  imagery: ReadonlySet<Imagery>
  /** The earth's terrain now. */
  currentTerrain: () => Terrain | null
  /** The earth's `attachTerrain`. */
  attachTerrain: (terrain: Terrain | null) => void
  /** The earth's `applyStyleView`: a style's root `projection` and starting view. */
  applyRootView: (root: StyleRoot) => void
  requestFrame: () => void
}

/**
 * Follows the root properties of an `Earth`'s map styles (`projection`, `center`…, `terrain`), and builds the terrain
 * of the first style with a root `terrain` while the app sets none.
 *
 * @internal
 */
export class EarthStyles {
  /** The terrain the app set with `setTerrain`; without one, the earth's terrain is built from a style's root `terrain`. */
  appTerrain: Terrain | null = null
  /** The terrain built from a map style's root `terrain`, while the app sets none. */
  styleTerrain: StyleTerrain | null = null
  /** Map style sources of the imagery layers, followed for their root properties: their last read root and how to stop. */
  readonly followed = new Map<MapStyleSource, { root: StyleRoot | null; stop: () => void }>()
  /** Style root warnings already logged, so each is reported once. */
  readonly warnings = new Set<string>()

  constructor(protected readonly options: EarthStylesOptions) {}

  /** Map style sources of the imagery layers, in the order the layers were added. */
  *mapStyleSources(): Iterable<MapStyleSource> {
    for (const imagery of this.options.imagery) {
      for (const source of imagery.sources) if (typeof (source as Partial<MapStyleSource>).getStyleRoot === 'function') yield source as MapStyleSource
    }
  }

  /** Starts following the root properties of new map styles, stops for those gone, and updates the style terrain. */
  follow(): void {
    const current = new Set(this.mapStyleSources())

    for (const [source, followed] of this.followed) {
      if (current.has(source)) continue

      followed.stop()
      this.followed.delete(source)
    }

    for (const source of current) if (!this.followed.has(source)) this.startFollowing(source)

    this.updateTerrain()
  }

  /** Follows a style's root `projection`, `center`… (first load only) and `terrain`, after it loaded or changed. */
  applyRoot(source: MapStyleSource): void {
    const followed = this.followed.get(source)

    if (followed === undefined) return

    const root = source.getStyleRoot()

    followed.root = root
    if (root === null) return

    for (const warning of root.warnings) {
      if (this.warnings.has(warning)) continue

      this.warnings.add(warning)
      console.warn(warning)
    }

    this.options.applyRootView(root)
    this.updateTerrain()
    this.options.requestFrame()
  }

  /**
   * Sets the earth's terrain: the app's, else one built from the root `terrain` of the first map style that has one
   * (rebuilt when its source changes, exaggeration applied in place), else none.
   */
  updateTerrain(): void {
    const wanted = this.wantedTerrain()
    const previous = this.styleTerrain

    if (wanted !== null && previous !== null && previous.source === wanted.source && previous.key === wanted.key) {
      previous.terrain.exaggeration = wanted.root.terrain!.exaggeration

      return
    }

    const built = wanted === null ? null : this.buildTerrain(wanted)

    this.styleTerrain = built
    if (wanted !== null && built === null) {
      this.options.attachTerrain(this.appTerrain ?? null)
      if (previous !== null) disposeStyleTerrain(previous)

      return
    }

    this.options.attachTerrain(this.appTerrain ?? built?.terrain ?? null)
    if (previous !== null && previous !== built) disposeStyleTerrain(previous)
  }

  /** Stops following every style and drops the style terrain's frame requests (the earth disposes its terrain). */
  dispose(): void {
    for (const followed of this.followed.values()) followed.stop()

    this.followed.clear()
    this.styleTerrain?.removeFrameRequestListener()
  }

  protected startFollowing(source: MapStyleSource): void {
    const onStyleData = () => this.applyRoot(source)

    source.addEventListener('styledata', onStyleData)
    this.followed.set(source, { root: null, stop: () => source.removeEventListener('styledata', onStyleData) })
    if (source.getMapStyle().isLoaded) {
      this.applyRoot(source)
    } else if (this.options.currentTerrain() === null) {
      // Nothing draws the style yet (no terrain), so nothing loads it: load it to read its root `terrain`.
      source
        .getMapStyle()
        .load()
        .catch((error: unknown) => console.warn(`MapStyleSource: the style could not load, so its root properties are not read. ${(error as Error).message}`))
    }
  }

  protected wantedTerrain(): WantedTerrain | null {
    if (this.appTerrain !== null) return null

    for (const source of this.mapStyleSources()) {
      const root = this.followed.get(source)?.root

      if (root?.terrain != null) return { source, key: JSON.stringify([root.terrain.sourceId, root.terrain.source]), root }
    }

    return null
  }

  /** Builds the style terrain asked for; null, warning, when it cannot be built. */
  protected buildTerrain(wanted: WantedTerrain): StyleTerrain | null {
    const { source, exaggeration } = wanted.root.terrain!
    let terrain: Terrain

    try {
      terrain = new Terrain({ sources: [new RasterDemSource(source)], exaggeration })
    } catch (error) {
      // `readStyleRoot` checks the source; anything it misses must not break the earth for every later change.
      console.warn(
        `MapStyleSource: the style's terrain could not be built, so it is ignored; put a <RasterDemSource> in the <Terrain> instead. ${(error as Error).message}`,
      )

      return null
    }

    const removeFrameRequestListener = terrain.addFrameRequestListener(() => this.options.requestFrame())

    return { source: wanted.source, key: wanted.key, terrain, removeFrameRequestListener }
  }
}

const disposeStyleTerrain = (styleTerrain: StyleTerrain): void => {
  styleTerrain.removeFrameRequestListener()
  styleTerrain.terrain.dispose()
}
