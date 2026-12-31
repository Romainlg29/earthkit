import { HEIGHT_OFFSET_ATTRIBUTE } from '@earthkit/globe/tiles'
import { TERRAIN_SURFACE_ATTRIBUTE } from '@earthkit/globe/nodes'
import { type PluginContext, type PluginFrame } from '@earthkit/globe/plugin'
import { BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh, PerspectiveCamera, Vector3, type InstancedMesh, type Object3D } from 'three'

/** The object scattered: a box standing on y = 0. */
export const geometry = new BoxGeometry(2, 8, 2).translate(0, 4, 0)

const EQUATORIAL_RADIUS = 6_378_137
const ECCENTRICITY_SQUARED = 0.00669437999014

export const ecef = (longitude: number, latitude: number, height: number, target = new Vector3()): Vector3 => {
  const sine = Math.sin(latitude)
  const radius = EQUATORIAL_RADIUS / Math.sqrt(1 - ECCENTRICITY_SQUARED * sine * sine)

  return target.set(
    (radius + height) * Math.cos(latitude) * Math.cos(longitude),
    (radius + height) * Math.cos(latitude) * Math.sin(longitude),
    (radius * (1 - ECCENTRICITY_SQUARED) + height) * sine,
  )
}

export const up = (longitude: number, latitude: number): Vector3 => {
  return new Vector3(Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude))
}

/** A terrain tile about 2 km wide at a height, as the terrain builds it: positions about its centre, with its attributes. */
export const createTile = (heightMeters: number, slopeDegrees: number) => {
  const west = 0.1
  const south = 0.7
  const size = 2000 / 6_371_000
  const region = [west, south, west + size, south + size, heightMeters, heightMeters]
  const center = ecef(west + size / 2, south + size / 2, heightMeters)
  const side = 9
  const positions: number[] = []
  const normals: number[] = []
  const surfaces: number[] = []
  const lifts: number[] = []
  const indices: number[] = []

  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const longitude = west + (size * column) / (side - 1)
      const latitude = south + (size * row) / (side - 1)
      const point = ecef(longitude, latitude, heightMeters).sub(center)

      positions.push(point.x, point.y, point.z)
      const normal = up(longitude, latitude)

      normals.push(normal.x, normal.y, normal.z)
      // The slope as the terrain's surface attribute holds it: the normal's east component.
      surfaces.push(heightMeters, Math.sin((slopeDegrees * Math.PI) / 180), 0)
      lifts.push(normal.x * heightMeters, normal.y * heightMeters, normal.z * heightMeters)
      if (row < side - 1 && column < side - 1) {
        const first = row * side + column

        indices.push(first, first + 1, first + side, first + 1, first + side + 1, first + side)
      }
    }
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3))
  geometry.setAttribute(TERRAIN_SURFACE_ATTRIBUTE, new BufferAttribute(new Float32Array(surfaces), 3))
  geometry.setAttribute(HEIGHT_OFFSET_ATTRIBUTE, new BufferAttribute(new Float32Array(lifts), 3))
  geometry.setIndex(indices)
  const mesh = new Mesh(geometry)

  mesh.position.copy(center)
  const scene = new Group()

  scene.add(mesh)
  scene.updateMatrixWorld(true)

  return { tile: { boundingVolume: { region }, engineData: { scene } }, center, mesh }
}

export const createHarness = (tiles: ReturnType<typeof createTile>[], options: { renderer?: unknown } = {}) => {
  const listeners = new Map<string, (event: { tile: unknown }) => void>()
  const terrain = {
    exaggeration: 1,
    tiles: {
      visibleTiles: new Set(tiles.map(({ tile }) => tile)),
      addEventListener: (type: string, listener: (event: { tile: unknown }) => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    },
  }
  const earth = { terrain, requestFrame() {} }
  const root = new Group()
  const updates: ((frame: PluginFrame) => boolean | void)[] = []
  const disposals: (() => void)[] = []
  const context = {
    earth,
    addObject: (object: Object3D) => {
      root.add(object)

      return () => root.remove(object)
    },
    onUpdate: (callback: (frame: PluginFrame) => boolean | void) => updates.push(callback),
    onDispose: (callback: () => void) => disposals.push(callback),
  } as unknown as PluginContext
  const camera = new PerspectiveCamera()
  const run = (cameraPosition: Vector3, morph = 0): boolean => {
    camera.position.copy(cameraPosition)
    camera.updateMatrixWorld(true)
    let more = false

    for (const update of updates) {
      more = update({ earth, camera, morph, deltaSeconds: 1 / 60, renderer: options.renderer } as unknown as PluginFrame) === true || more
    }

    return more
  }
  const settle = (cameraPosition: Vector3): void => {
    for (let frame = 0; frame < 1000 && run(cameraPosition); frame++);
  }
  const meshes = () => root.children.flatMap(group => group.children) as InstancedMesh[]

  return { context, terrain, listeners, run, settle, meshes, camera, dispose: () => disposals.forEach(dispose => dispose()) }
}

const unpackSnorm = (bits: number): number => Math.max(-1, ((bits << 16) >> 16) / 32767)

/** A direction out of `packedAxes.ts`' octahedral coordinates, as the impostors' shader reads it. */
export const unpackDirection = (packed: number): Vector3 => {
  const across = unpackSnorm(packed & 0xffff)
  const down = unpackSnorm(packed >>> 16)
  const height = 1 - Math.abs(across) - Math.abs(down)
  const fold = Math.max(-height, 0)

  return new Vector3(across >= 0 ? across - fold : across + fold, down >= 0 ? down - fold : down + fold, height).normalize()
}
