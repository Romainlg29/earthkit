import { GeographicInstances, type Earth, type GeographicInstance } from '@earthkit/globe'
import type { ScreenPosition } from '@earthkit/globe/geodesy'
import { PLUGIN_API_VERSION, type EarthPlugin, type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import {
  Color,
  CylinderGeometry,
  InstancedMesh,
  Mesh,
  Raycaster,
  Vector2,
  type Camera,
  type ColorRepresentation,
  type Intersection,
  type Material,
} from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { defined } from './defined.js'
import { GroundFollower, readGround } from './GroundWatch.js'
import type { LayerPosition } from './LineLayer.js'

/** One column. */
export interface Column {
  /** Where it stands. Its height, if given, is that of its foot, above the ground or the ellipsoid (`heightReference`). */
  position: LayerPosition
  /** How tall it is. */
  heightMeters: number
  /** Default: the settings' `color`. */
  color?: ColorRepresentation
  /** Default: the settings' `radiusMeters`. */
  radiusMeters?: number
}

/** The settings of `Columns` that can change while it runs. */
export interface ColumnsSettings {
  /** Default: `'#4dabf7'`. */
  color?: ColorRepresentation
  /** Default: 1000. */
  radiusMeters?: number
  /** Times every column's height. Default: 1. */
  heightScale?: number
  /** What a column stands on: `'ground'`, the terrain as it is loaded, or `'ellipsoid'`. Default: `'ground'`. */
  heightReference?: 'ellipsoid' | 'ground'
}

/** The options of `Columns`. */
export interface ColumnsOptions extends ColumnsSettings {
  /** Default: `'columns'`. */
  name?: string
  columns?: Iterable<Column>
  /** Sides of a column: 4 for bars, 6 for hexagons, 24 for round ones. Read once. Default: 6. */
  sides?: number
  /** Its material, which stays yours to dispose. Read once. Default: a matt one, lit by the scene. */
  material?: Material
}

/** How far down a column on the ground reaches, in times its radius, so its foot does not show on a slope. */
const FOOT_DEPTH = 1

const instance: GeographicInstance = {
  longitudeDegrees: 0,
  latitudeDegrees: 0,
  heightMeters: 0,
  headingDegrees: 0,
  pitchDegrees: 0,
  rollDegrees: 0,
  scaleX: 1,
  scaleY: 1,
  scaleZ: 1,
}
const color = new Color()

/** @internal */
export const COLUMNS_DEFAULTS: Required<ColumnsSettings> = { color: '#4dabf7', radiusMeters: 1000, heightScale: 1, heightReference: 'ground' }

/**
 * Columns standing on the Earth, as tall as a number: people per city, sales per shop, readings per station, or a hexagon
 * grid. Tens of thousands draw in one call. A plugin: install it with `earth.addPlugin`.
 *
 * @example
 * ```ts
 * import type { Earth } from '@earthkit/globe'
 * import { Columns } from '@earthkit/data-layers'
 *
 * declare const earth: Earth
 *
 * const cities = new Columns({ radiusMeters: 20_000, sides: 24 })
 *
 * cities.setColumns([
 *   { position: [2.35, 48.86], heightMeters: 1_100_000, color: '#ff6b6b' },
 *   { position: [4.84, 45.76], heightMeters: 230_000, color: '#ffd43b' },
 * ])
 * earth.addPlugin(cities)
 * earth.addEventListener('click', event => {
 *   const index = cities.pick(event.screen)
 *   if (index !== null) console.log(cities.columns[index])
 * })
 * ```
 */
export class Columns implements EarthPlugin {
  readonly name: string
  readonly apiVersion = PLUGIN_API_VERSION
  readonly settings: Required<ColumnsSettings>
  protected readonly instances: GeographicInstances
  protected readonly ownMaterial: Material | null
  protected readonly ground = new GroundFollower(index => this.place(index, false))
  protected readonly raycaster = new Raycaster()
  protected earth: Earth | null = null
  protected camera: Camera | null = null
  protected items: readonly Column[] = []
  /** The ground last seen under each column: it is not known off the screen. NaN before the first time. */
  protected groundMeters = new Float64Array(0)
  protected stale = true

  constructor({ name = 'columns', columns = [], sides = 6, material, ...settings }: ColumnsOptions = {}) {
    if (!Number.isInteger(sides) || sides < 3) throw new Error(`Columns: sides must be a whole number of 3 or more, got ${sides}.`)

    this.name = name
    this.ownMaterial = material === undefined ? new MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0, flatShading: sides < 12 }) : null
    // Its axis up, its foot at the origin: scaled by the radius and the height.
    const geometry = new CylinderGeometry(1, 1, 1, sides).rotateX(Math.PI / 2).translate(0, 0, 0.5)

    this.instances = new GeographicInstances({ model: new Mesh(geometry, material ?? this.ownMaterial!), colors: true })
    this.settings = { ...COLUMNS_DEFAULTS }
    this.setSettings(settings)
    this.setColumns(columns)
  }

  /** The columns drawn. `pick` returns an index into them. */
  get columns(): readonly Column[] {
    return this.items
  }

  install(context: PluginContext): void {
    this.earth = context.earth
    this.stale = true
    context.addObject(this.instances.object)
    context.onUpdate(frame => this.update(frame))
    context.onDispose(() => {
      this.instances.dispose()
      this.ownMaterial?.dispose()
      this.earth = null
      this.camera = null
    })
  }

  /** Replaces the columns. */
  setColumns(columns: Iterable<Column>): void {
    this.items = [...columns]
    this.groundMeters = new Float64Array(this.items.length).fill(Number.NaN)
    this.redraw()
  }

  /** Changes some settings; the others stay. */
  setSettings(settings: ColumnsSettings): void {
    Object.assign(this.settings, defined(settings))
    this.redraw()
  }

  /** The column drawn at a screen point (CSS pixels from the canvas's corner): its index, or null. Terrain in front does not hide it. */
  pick({ xPixels, yPixels }: ScreenPosition): number | null {
    const { earth, camera } = this

    if (earth === null || camera === null || this.items.length === 0) return null

    const { viewportWidthPixels, viewportHeightPixels } = earth.camera
    const hits: Intersection[] = []

    this.raycaster.setFromCamera(new Vector2((xPixels / viewportWidthPixels) * 2 - 1, 1 - (yPixels / viewportHeightPixels) * 2), camera)
    for (const mesh of this.instances.getMeshes()) {
      mesh.updateWorldMatrix(true, false)
      // The sphere three keeps around the instances is of where they were.
      mesh.boundingSphere = null
      InstancedMesh.prototype.raycast.call(mesh, this.raycaster, hits)
    }

    return hits.toSorted((first, second) => first.distance - second.distance)[0]?.instanceId ?? null
  }

  protected redraw(): void {
    this.stale = true
    this.earth?.requestFrame()
  }

  protected update({ camera, earth, deltaSeconds }: PluginFrame): void {
    this.camera = camera
    if (this.instances.begin(camera, earth.view) || this.stale) this.placeAll(this.stale)
    else if (this.settings.heightReference === 'ground') this.ground.update(earth, deltaSeconds, this.items.length)

    this.stale = false
    this.instances.commit(this.items.length)
  }

  /** The ground under a column, or the last seen there; 0 until then. */
  protected readGroundUnder(index: number, longitudeDegrees: number, latitudeDegrees: number): number {
    const seen = readGround(this.earth, longitudeDegrees, latitudeDegrees)

    if (seen !== null) this.groundMeters[index] = seen

    const known = this.groundMeters[index]!

    return Number.isNaN(known) ? 0 : known
  }

  protected placeAll(withColors: boolean): void {
    this.ground.placedAll()
    for (let index = 0; index < this.items.length; index++) this.place(index, withColors)
  }

  protected place(index: number, withColor: boolean): void {
    const { settings } = this
    const column = this.items[index]!
    const onGround = settings.heightReference === 'ground'
    const [longitudeDegrees, latitudeDegrees, footMeters = 0] = column.position
    const radius = column.radiusMeters ?? settings.radiusMeters
    const groundMeters = onGround ? this.readGroundUnder(index, longitudeDegrees, latitudeDegrees) : 0
    const buried = onGround ? FOOT_DEPTH * radius : 0
    const height = column.heightMeters * settings.heightScale

    instance.longitudeDegrees = longitudeDegrees
    instance.latitudeDegrees = latitudeDegrees
    instance.heightMeters = footMeters + groundMeters - buried
    instance.scaleX = radius
    instance.scaleY = radius
    // A flat box has no volume to light.
    instance.scaleZ = Math.max(height + buried, 1e-3)
    this.instances.setAt(index, instance)
    if (withColor) this.instances.setColorAt(index, color.set(column.color ?? settings.color))
  }
}
