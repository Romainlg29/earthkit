import { GeographicLines, type Earth, type GeographicLine, type GeographicLineVertex } from '@earthkit/globe'
import { EARTH_MEAN_RADIUS_METERS } from '@earthkit/globe/geodesy'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { Color, type ColorRepresentation, type PerspectiveCamera } from 'three'

import { defined } from './defined.js'
import { readGround } from './GroundWatch.js'
import { readScreenGround, type ScreenGround, type ScreenView } from './screenGround.js'
import type { FieldVector, VectorField } from './VectorField.js'

const DEGREES = Math.PI / 180

/** The settings of `WindParticles` that can change while it runs. */
export interface WindParticlesSettings {
  /** Colours by speed, slowest first: `[metresPerSecond, colour]`, blended between. Default: from blue through green and yellow to red at 30 m/s. */
  colors?: ReadonlyArray<readonly [speedMetersPerSecond: number, color: ColorRepresentation]>
  /** Default: 1.5. */
  widthPixels?: number
  /** Default: 0.85. */
  opacity?: number
  /** How fast a particle in a flow of 1 m/s crosses the screen. It looks the same at every zoom. Raise it for slow ocean currents. Default: 6. */
  pixelsPerSecond?: number
  /** Seconds a particle lives. Default: 4. */
  lifeSeconds?: number
  /** Seconds of its way that show behind a particle. Default: 1.2. */
  tailSeconds?: number
  /** How high they are drawn. Default: 0. */
  heightMeters?: number
  /** What that height is above. `'ground'` drapes them on the terrain; it costs more. Default: `'ellipsoid'`. */
  heightReference?: 'ellipsoid' | 'ground'
}

/** The options of `WindParticles`. */
export interface WindParticlesOptions extends WindParticlesSettings {
  /** Default: `'wind-particles'`. */
  name?: string
  /** The flow. Null draws nothing until `setField`. Default: null. */
  field?: VectorField | null
  /** Particles alive at once. Read once. Default: 3000. */
  count?: number
  /** Pieces of each particle's way: more follow tight eddies better. Read once. Default: 20. */
  segments?: number
}

/** A particle: its line, and the second it is gone and may start anew. */
interface Particle {
  line: GeographicLine
  endSeconds: number
}

/** The most particles started per frame, so a new field or a jump of the camera costs no long frame. */
const MAXIMUM_STARTS_PER_FRAME = 150
/** Points of the screen tried for a start before the particle waits for the next frame. */
const TRIES = 4
/** Seconds a particle waits when the flow is nowhere to be found where it tried. */
const RETRY_SECONDS = 0.25
/** Seconds over which the particles start anew in another view: not all at once, which would blink. */
const RESTART_SECONDS = 0.6
/** The camera has gone to another view when what a pixel covers changes by this factor. */
const ZOOM_CHANGE = 1.6
/** The values start again from 0 past this, while float32 still holds a hundredth of a second. */
const MAXIMUM_VALUE_SECONDS = 50_000

const DEFAULT_COLORS: NonNullable<WindParticlesSettings['colors']> = [
  [0, '#4c78d8'],
  [6, '#4fc3c7'],
  [12, '#8bd450'],
  [18, '#f5d442'],
  [24, '#f58a3c'],
  [30, '#e5404d'],
]

const ground: ScreenGround = { longitudeDegrees: 0, latitudeDegrees: 0, distanceMeters: 0 }
const center: ScreenGround = { longitudeDegrees: 0, latitudeDegrees: 0, distanceMeters: 0 }
const flow: FieldVector = { east: 0, north: 0 }
const vertex: GeographicLineVertex = { longitudeDegrees: 0, latitudeDegrees: 0, heightMeters: 0, value: 0 }

/** @internal */
export const WIND_PARTICLES_DEFAULTS: Required<WindParticlesSettings> = {
  colors: DEFAULT_COLORS,
  widthPixels: 1.5,
  opacity: 0.85,
  pixelsPerSecond: 6,
  lifeSeconds: 4,
  tailSeconds: 1.2,
  heightMeters: 0,
  heightReference: 'ellipsoid',
}

/**
 * Particles carried by a wind or an ocean current, as weather maps draw it: each starts at a random point of the screen,
 * follows the field, coloured by speed, and fades. As many show at every zoom, on the globe and on the flat map. A plugin:
 * install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { GridVectorField, WindParticles } from '@earthkit/data-layers'
 *
 * declare const earth: Earth
 * declare const east: Float32Array, north: Float32Array
 *
 * const wind = new WindParticles({ field: new GridVectorField({ columns: 360, rows: 181, east, north }), count: 4000 })
 *
 * earth.addPlugin(wind)
 * // The next hour of the forecast, later on.
 * wind.setField(new GridVectorField({ columns: 360, rows: 181, east, north }))
 * ```
 */
export class WindParticles implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly settings: Required<WindParticlesSettings>
  protected readonly lines = new GeographicLines({ fadeWindow: true })
  protected readonly particles: Particle[] = []
  protected readonly count: number
  protected readonly segments: number
  /** Speeds and their linear colours, four numbers each. */
  protected ramp = new Float64Array(0)
  protected fieldValue: VectorField | null
  protected earth: Earth | null = null
  protected seconds = 0
  /** The particle looked at next: they are gone through in turn. */
  protected next = 0
  /** What a pixel covered at the middle of the screen when the particles in flight started. */
  protected metersPerPixel = 0
  protected morph = 0
  /** The ground last seen along the way being laid, for where it leaves the screen. */
  protected groundMeters = 0

  constructor({ name = 'wind-particles', field = null, count = 3000, segments = 20, ...settings }: WindParticlesOptions = {}) {
    if (!Number.isInteger(count) || count < 1) throw new Error(`WindParticles: count must be a whole number of 1 or more, got ${count}.`)

    if (!Number.isInteger(segments) || segments < 2) throw new Error(`WindParticles: segments must be a whole number of 2 or more, got ${segments}.`)

    this.name = name
    this.count = count
    this.segments = segments
    this.fieldValue = field
    this.settings = { ...WIND_PARTICLES_DEFAULTS }
    this.setSettings(settings)
  }

  /** The flow drawn. */
  get field(): VectorField | null {
    return this.fieldValue
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    context.addObject(this.lines.mesh)
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.lines.dispose()
      this.earth = null
    })
  }

  /** Changes the flow. Particles in flight finish their way in the old one, so one hour blends into the next. */
  setField(field: VectorField | null): void {
    this.fieldValue = field
    this.earth?.requestFrame()
  }

  /** Changes some settings, for the particles to come; the others stay. */
  setSettings(settings: WindParticlesSettings): void {
    const { lifeSeconds = 1, tailSeconds = 1, colors = this.settings.colors } = settings

    if (!(lifeSeconds > 0) || !(tailSeconds > 0)) {
      throw new Error(`WindParticles: lifeSeconds and tailSeconds must be more than 0, got ${lifeSeconds} and ${tailSeconds}.`)
    }

    if (colors.length === 0) throw new Error('WindParticles: colors needs one [metresPerSecond, colour] pair or more.')

    Object.assign(this.settings, defined(settings))
    this.ramp = Float64Array.from(
      colors.flatMap(([speed, value]) => {
        const [red, green, blue] = new Color(value).toArray()

        return [speed, red, green, blue]
      }),
    )
    this.lines.setOptions({ opacity: this.settings.opacity })
    this.earth?.requestFrame()
  }

  /** @hot */
  protected update(frame: PluginFrame): boolean {
    const { deltaSeconds } = frame

    // A tab that comes back after a while must not find every particle gone at once.
    this.seconds += Math.min(deltaSeconds, 0.1)
    if (this.seconds > MAXIMUM_VALUE_SECONDS) this.restart()

    this.followView(frame)
    this.lines.setValueWindow(this.seconds - this.settings.tailSeconds, this.seconds)
    if (this.fieldValue !== null) this.startParticles(frame)

    this.lines.update(frame)

    return this.fieldValue !== null || this.isAnyAlive()
  }

  /** Whether a particle still has its tail to draw out. @hot */
  protected isAnyAlive(): boolean {
    for (const { endSeconds } of this.particles) if (endSeconds > this.seconds) return true

    return false
  }

  /** Has the particles start anew soon when the camera went to another scale, where their ways are too short or too long. @hot */
  protected followView(view: ScreenView): void {
    // The sky may fill the middle of the screen.
    if (!readScreenGround(view, 0, 0, center) && !readScreenGround(view, 0, -0.9, center)) return

    const metersPerPixel = center.distanceMeters * this.pixelAngle(view)
    const ratio = metersPerPixel / this.metersPerPixel
    const morphed = Math.abs(view.earth.view.morph - this.morph) > 0.5

    if (!morphed && ratio < ZOOM_CHANGE && ratio > 1 / ZOOM_CHANGE) return

    this.metersPerPixel = metersPerPixel
    this.morph = view.earth.view.morph
    for (const particle of this.particles) particle.endSeconds = Math.min(particle.endSeconds, this.seconds + Math.random() * RESTART_SECONDS)
  }

  /** Ends every particle; they start again over the next frames. */
  protected restart(): void {
    this.lines.clear()
    this.particles.length = 0
    this.next = 0
    this.seconds = 0
  }

  /** @hot */
  protected startParticles(view: ScreenView): void {
    let starts = 0

    // Fresh ones first, over a whole life, so they do not all start and end together.
    const wanted = Math.min(this.count, Math.ceil((this.count * (this.seconds + 0.05)) / this.settings.lifeSeconds))

    for (; this.particles.length < wanted && starts < MAXIMUM_STARTS_PER_FRAME; starts++) this.start(this.addParticle(), view)

    for (let checked = 0; checked < this.particles.length && starts < MAXIMUM_STARTS_PER_FRAME; checked++) {
      this.next = (this.next + 1) % this.particles.length
      const particle = this.particles[this.next]!

      if (particle.endSeconds > this.seconds) continue

      this.start(particle, view)
      starts++
    }
  }

  protected addParticle(): Particle {
    const particle = { line: this.lines.addLine(this.segments), endSeconds: 0 }

    this.particles.push(particle)

    return particle
  }

  /** Lays a particle's whole way, from a random point of the screen; the shader's window then runs along it. @hot */
  protected start(particle: Particle, view: ScreenView): void {
    const { lifeSeconds, tailSeconds } = this.settings

    this.lines.clearLine(particle.line)
    if (!this.findStart(view)) {
      particle.endSeconds = this.seconds + RETRY_SECONDS

      return
    }

    particle.line.pen.widthPixels = this.settings.widthPixels
    // Not all the same length, so no beat shows.
    const life = lifeSeconds * (0.6 + Math.random() * 0.8)
    const stepSeconds = life / this.segments
    // The flat map's metres are Mercator's, longer than the ground's away from the equator.
    const metersPerMapMeter = view.earth.view.morph > 0.5 ? Math.cos(ground.latitudeDegrees * DEGREES) : 1
    const metersPerPixel = ground.distanceMeters * this.pixelAngle(view) * metersPerMapMeter
    // Seconds of the flow per second on the screen.
    const hurry = this.settings.pixelsPerSecond * metersPerPixel
    let { longitudeDegrees, latitudeDegrees } = ground
    let step = 0

    // The vertex holds each step's place, not `append`'s arguments: V8 allocates each fraction passed on.
    for (; step <= this.segments; step++) {
      if (!this.fieldValue!.sample(longitudeDegrees, latitudeDegrees, flow)) break

      vertex.longitudeDegrees = longitudeDegrees
      vertex.latitudeDegrees = latitudeDegrees
      vertex.value = this.seconds + step * stepSeconds
      this.append(particle.line)
      const degreesPerMeter = 1 / (EARTH_MEAN_RADIUS_METERS * DEGREES)

      longitudeDegrees += (flow.east * hurry * stepSeconds * degreesPerMeter) / Math.max(Math.cos(latitudeDegrees * DEGREES), 0.01)
      latitudeDegrees += flow.north * hurry * stepSeconds * degreesPerMeter
      // Past a pole the way goes no further.
      if (Math.abs(latitudeDegrees) > 89.5) break
    }

    particle.endSeconds = this.seconds + step * stepSeconds + tailSeconds
  }

  /** A random point of the screen where there is a flow, into `ground`. @hot */
  protected findStart(view: ScreenView): boolean {
    for (let attempt = 0; attempt < TRIES; attempt++) {
      // A little past the edges, for the ways that lead into view.
      if (!readScreenGround(view, (Math.random() * 2 - 1) * 1.1, (Math.random() * 2 - 1) * 1.1, ground)) continue

      if (this.fieldValue!.sample(ground.longitudeDegrees, ground.latitudeDegrees, flow)) return true
    }

    return false
  }

  /** Continues a way to `vertex`, coloured by `flow`. @hot */
  protected append(line: GeographicLine): void {
    const { heightMeters, heightReference } = this.settings

    this.readColor(line)
    if (heightReference === 'ground') this.groundMeters = readGround(this.earth, vertex.longitudeDegrees, vertex.latitudeDegrees) ?? this.groundMeters

    vertex.heightMeters = heightMeters + (heightReference === 'ground' ? this.groundMeters : 0)
    this.lines.append(line, vertex)
  }

  /** The colour of the speed of `flow`, onto the line's pen. @hot */
  protected readColor(line: GeographicLine): void {
    const speed = Math.sqrt(flow.east * flow.east + flow.north * flow.north)
    const { ramp } = this
    const last = ramp.length / 4 - 1
    let stop = 0

    while (stop < last && speed > ramp[(stop + 1) * 4]!) stop++

    const from = stop * 4
    const to = Math.min(stop + 1, last) * 4
    const width = ramp[to]! - ramp[from]!
    const share = width > 0 ? Math.min(Math.max((speed - ramp[from]!) / width, 0), 1) : 0
    const color = line.pen.color as [number, number, number]

    color[0] = ramp[from + 1]! + (ramp[to + 1]! - ramp[from + 1]!) * share
    color[1] = ramp[from + 2]! + (ramp[to + 2]! - ramp[from + 2]!) * share
    color[2] = ramp[from + 3]! + (ramp[to + 3]! - ramp[from + 3]!) * share
  }

  /** What a pixel covers a metre away. @hot */
  protected pixelAngle(view: ScreenView): number {
    return 2 / ((view.camera as PerspectiveCamera).projectionMatrix.elements[5]! * Math.max(view.earth.camera.viewportHeightPixels, 1))
  }
}
