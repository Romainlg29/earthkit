import { zoomToMercatorMetersPerPixel, WEB_MERCATOR_HALF_EXTENT_METERS } from '@earthkit/globe/geodesy'
import type { Earth } from '@earthkit/globe'
import {
  PLUGIN_API_VERSION,
  type DrapedLayerDrawInputs,
  type DrapedLayerHandle,
  type PluginContext,
  type PluginFrame,
  type StatefulPlugin,
} from '@earthkit/globe/plugin'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DoubleSide,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Scene,
  type ColorRepresentation,
} from 'three'
import { attribute, float, uniform, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial } from 'three/webgpu'

import { defined } from './defined.js'
import { chooseSpacingDegrees, findGridCrossing, formatGraticuleAngle, regionSpacingDegrees, turnTowards } from './graticuleGrid.js'
import { readScreenGround, type ScreenGround, type ScreenView } from './screenGround.js'

/** The settings of `Graticule`, all of which can change while it runs. */
export interface GraticuleSettings {
  /** Default: `'white'`. */
  color?: ColorRepresentation
  /** Default: 0.5. */
  opacity?: number
  /** Default: 1. */
  widthPixels?: number
  /** Degrees between two lines, everywhere. Null: picked by zoom, among round numbers down to a second. Default: null. */
  spacingDegrees?: number | null
  /** The least distance between two lines when the spacing is picked. Default: 110. */
  minimumSpacingPixels?: number
}

/** The number of a grid line, where the line leaves the screen. */
export interface GraticuleLabel {
  /** `48° 30′ N`. */
  text: string
  degrees: number
  axis: 'longitude' | 'latitude'
  /** The edge of the screen it stands at: meridians at the bottom, parallels at the left. */
  edge: 'bottom' | 'left'
  /** CSS pixels from the canvas's top-left corner. */
  xPixels: number
  yPixels: number
}

/** What a `Graticule` shows now. */
export interface GraticuleState {
  readonly spacingDegrees: number
  /** Worked out only while something is subscribed. */
  readonly labels: readonly GraticuleLabel[]
}

/** Points looked at along an edge of the screen for the lines that cross it. */
const EDGE_SAMPLES = 48
/** The least distance between two labels along an edge: the room their text takes. */
const LABEL_SPACING_PIXELS = { longitude: 72, latitude: 20 }
/** Draws after which a region's vertices are no longer in use by the GPU. */
const RETIRE_FRAMES = 3

const samples: ScreenGround[] = Array.from({ length: EDGE_SAMPLES + 1 }, () => ({ longitudeDegrees: 0, latitudeDegrees: 0, distanceMeters: 0 }))

/** @internal */
export const GRATICULE_DEFAULTS: Required<GraticuleSettings> = { color: 'white', opacity: 0.5, widthPixels: 1, spacingDegrees: null, minimumSpacingPixels: 110 }

/**
 * A grid of longitudes and latitudes, draped on the terrain as map styles are, its lines closer as the camera goes down.
 * Its state holds the number of each line where it leaves the screen, to write there. A plugin: install it with
 * `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { Graticule } from '@earthkit/data-layers'
 *
 * declare const earth: Earth
 *
 * const graticule = new Graticule({ color: '#ffffff', opacity: 0.4 })
 *
 * earth.addPlugin(graticule)
 * graticule.subscribe(({ labels }) => console.log(labels.map(label => label.text)))
 * ```
 */
export class Graticule implements StatefulPlugin<GraticuleState> {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly settings: Required<GraticuleSettings>
  protected state: GraticuleState = { spacingDegrees: 30, labels: [] }
  protected readonly listeners = new Set<(state: GraticuleState) => void>()
  protected readonly scene = new Scene()
  protected readonly colorUniform = uniform(new Color('white'))
  protected readonly opacityUniform = uniform(1)
  protected readonly mesh: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  /** Vertices of regions drawn lately: each region needs its own until the GPU has drawn it. */
  protected readonly retired: Array<{ geometry: BufferGeometry; frame: number }> = []
  protected handle: DrapedLayerHandle | null = null
  protected earth: Earth | null = null
  protected frame = 0
  protected readonly lastView = new Matrix4()
  protected readonly lastProjection = new Matrix4()
  protected lastWidthPixels = 0
  protected lastHeightPixels = 0
  protected labelsStale = true

  constructor({ name = 'graticule', ...settings }: GraticuleSettings & { name?: string } = {}) {
    this.name = name
    this.settings = { ...GRATICULE_DEFAULTS }
    this.mesh = new Mesh(new BufferGeometry(), this.createMaterial())
    this.mesh.frustumCulled = false
    this.scene.add(this.mesh)
    this.setSettings(settings)
  }

  getState = (): GraticuleState => this.state

  subscribe = (listener: (state: GraticuleState) => void): (() => void) => {
    this.listeners.add(listener)
    this.labelsStale = true
    this.earth?.requestFrame()

    return () => void this.listeners.delete(listener)
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    this.handle = context.registerDrapedLayer({ id: this.name, premultipliedAlpha: true, draw: inputs => this.drawRegion(inputs) })
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      for (const { geometry } of this.retired) geometry.dispose()

      this.retired.length = 0
      this.mesh.geometry.dispose()
      this.mesh.material.dispose()
      this.handle = null
      this.earth = null
    })
  }

  /** Changes some settings; the others stay. */
  setSettings(settings: GraticuleSettings): void {
    const { spacingDegrees = null } = settings

    if (spacingDegrees !== null && !(spacingDegrees > 0)) throw new Error(`Graticule: spacingDegrees must be more than 0, or null, got ${spacingDegrees}.`)

    Object.assign(this.settings, defined(settings))
    this.colorUniform.value.set(this.settings.color)
    this.opacityUniform.value = this.settings.opacity
    this.labelsStale = true
    this.handle?.invalidate()
    this.earth?.requestFrame()
  }

  /** Soft-edged lines, in premultiplied colour: they cross each other over a clear texture. */
  protected createMaterial(): MeshBasicNodeMaterial {
    const material = new MeshBasicNodeMaterial({ transparent: true, blending: CustomBlending, depthTest: false, depthWrite: false, side: DoubleSide })

    material.blendSrc = OneFactor
    material.blendDst = OneMinusSrcAlphaFactor
    material.blendSrcAlpha = OneFactor
    material.blendDstAlpha = OneMinusSrcAlphaFactor
    // x: texels from the line's middle; y: half its width.
    const line = attribute<'vec2'>('gridLine', 'vec2')
    const coverage = line.y.sub(line.x.abs()).add(0.5).clamp(float(0), float(1)).mul(this.opacityUniform)

    material.colorNode = vec4(this.colorUniform.mul(coverage), coverage)

    return material
  }

  protected update(frame: PluginFrame): void {
    this.frame++
    while (this.retired.length > 0 && this.retired[0]!.frame < this.frame - RETIRE_FRAMES) this.retired.shift()!.geometry.dispose()

    if (!this.hasViewChanged(frame) && !this.labelsStale) return

    const spacingDegrees = this.settings.spacingDegrees ?? chooseSpacingDegrees(this.readZoom(frame), this.settings.minimumSpacingPixels)
    const spacingChanged = spacingDegrees !== this.state.spacingDegrees

    if (this.listeners.size === 0) {
      if (spacingChanged) this.state = { spacingDegrees, labels: [] }
    } else {
      this.state = { spacingDegrees, labels: this.readLabels(frame, spacingDegrees) }
      for (const listener of this.listeners) listener(this.state)
    }

    this.labelsStale = false
    if (spacingChanged) this.handle?.invalidate()
  }

  /** Whether another part of the Earth shows since the last time: the camera moved, its lens changed or the canvas was resized. */
  protected hasViewChanged({ camera, earth }: ScreenView): boolean {
    const { viewportWidthPixels, viewportHeightPixels } = earth.camera
    const isSame =
      this.lastView.equals(camera.matrixWorld) &&
      this.lastProjection.equals(camera.projectionMatrix) &&
      this.lastWidthPixels === viewportWidthPixels &&
      this.lastHeightPixels === viewportHeightPixels

    this.lastView.copy(camera.matrixWorld)
    this.lastProjection.copy(camera.projectionMatrix)
    this.lastWidthPixels = viewportWidthPixels
    this.lastHeightPixels = viewportHeightPixels

    return !isSame
  }

  /** The zoom at the middle of the screen, or at its bottom when the sky fills it. */
  protected readZoom(view: ScreenView): number {
    const { earth, camera } = view
    const [middle] = samples as [ScreenGround]

    if (!readScreenGround(view, 0, 0, middle) && !readScreenGround(view, 0, -0.9, middle)) return 0

    const verticalScale = camera.projectionMatrix.elements[5]!
    const metersPerPixel = (2 * middle.distanceMeters) / (verticalScale * Math.max(earth.camera.viewportHeightPixels, 1))
    // The flat map's metres are already Mercator's; the globe's grow towards the poles.
    const mercatorMeters = earth.view.morph > 0.5 ? metersPerPixel : metersPerPixel / Math.max(Math.cos((middle.latitudeDegrees * Math.PI) / 180), 0.05)

    return Math.log2(zoomToMercatorMetersPerPixel(0) / mercatorMeters)
  }

  /** The lines that cross the screen's bottom and left edges. */
  protected readLabels(view: ScreenView, spacingDegrees: number): GraticuleLabel[] {
    return [...this.readEdgeLabels(view, 'longitude', spacingDegrees), ...this.readEdgeLabels(view, 'latitude', spacingDegrees)]
  }

  /** The longitudes along the bottom, or the latitudes along the left. */
  protected readEdgeLabels(view: ScreenView, axis: 'longitude' | 'latitude', spacingDegrees: number): GraticuleLabel[] {
    const { viewportWidthPixels: width, viewportHeightPixels: height } = view.earth.camera
    const isBottom = axis === 'longitude'
    const labels: GraticuleLabel[] = []
    let lastPlace = -Infinity
    const seen = samples.map((sample, index) => {
      const place = (index / EDGE_SAMPLES) * 2 - 1

      return isBottom ? readScreenGround(view, place, -1, sample) : readScreenGround(view, -1, place, sample)
    })

    for (let index = 0; index < EDGE_SAMPLES; index++) {
      if (!seen[index]! || !seen[index + 1]!) continue

      const first = samples[index]![`${axis}Degrees`]
      const second = samples[index + 1]![`${axis}Degrees`]
      // Beside the first, so the line at 180° is found too.
      const crossing = findGridCrossing(first, isBottom ? turnTowards(second, first) : second, spacingDegrees)

      if (crossing === null) continue

      const share = (index + crossing.share) / EDGE_SAMPLES
      const place = share * (isBottom ? width : height)

      // Towards the horizon the lines close up.
      if (place - lastPlace < LABEL_SPACING_PIXELS[axis]) continue

      lastPlace = place

      labels.push({
        text: formatGraticuleAngle(crossing.degrees, axis, spacingDegrees),
        degrees: isBottom ? turnTowards(crossing.degrees, 0) : crossing.degrees,
        axis,
        ...(isBottom ? { edge: 'bottom', xPixels: place, yPixels: height } : { edge: 'left', xPixels: 0, yPixels: height - place }),
      })
    }

    return labels
  }

  /** The lines through one region of the terrain. */
  protected drawRegion({ renderer, region }: DrapedLayerDrawInputs): void {
    const { bounds, mercatorRange, resolutionPixels, zoom } = region
    const spacingDegrees = regionSpacingDegrees(this.state.spacingDegrees, zoom)
    const regionPixels = (mercatorRange[2] - mercatorRange[0]) * ((2 * WEB_MERCATOR_HALF_EXTENT_METERS) / zoomToMercatorMetersPerPixel(zoom))
    const halfTexels = Math.max((this.settings.widthPixels * resolutionPixels) / regionPixels / 2, 0.35)
    const positions: number[] = []
    const lines: number[] = []
    const reach = halfTexels + 1
    const addLine = (place: number, vertical: boolean): void => {
      for (const [end, side] of [
        [0, -1],
        [1, -1],
        [1, 1],
        [0, -1],
        [1, 1],
        [0, 1],
      ] as const) {
        const across = place + (side * reach) / resolutionPixels

        positions.push(vertical ? across : end, vertical ? end : across, 0)
        lines.push(side * reach, halfTexels)
      }
    }
    const middleDegrees = (bounds.westDegrees + bounds.eastDegrees) / 2

    // One more on either side: a line just outside still shows its edge.
    for (let index = Math.ceil(bounds.westDegrees / spacingDegrees) - 1; index <= Math.floor(bounds.eastDegrees / spacingDegrees) + 1; index++) {
      const longitudeDegrees = index * spacingDegrees
      const { x } = region.project([longitudeDegrees, 0])

      // `project` wraps to the nearest copy, which for the edge of the world is one side only.
      addLine(x, true)
      if (Math.abs(longitudeDegrees - middleDegrees) >= 180 - 1e-9) addLine(1 - x, true)
    }

    for (let index = Math.ceil(bounds.southDegrees / spacingDegrees) - 1; index <= Math.floor(bounds.northDegrees / spacingDegrees) + 1; index++) {
      const latitudeDegrees = index * spacingDegrees

      if (Math.abs(latitudeDegrees) < 85.05) addLine(region.project([0, latitudeDegrees]).y, false)
    }

    const geometry = new BufferGeometry()

    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
    geometry.setAttribute('gridLine', new BufferAttribute(new Float32Array(lines), 2))
    this.mesh.geometry = geometry
    this.retired.push({ geometry, frame: this.frame })
    renderer.render(this.scene, region.camera)
  }
}
