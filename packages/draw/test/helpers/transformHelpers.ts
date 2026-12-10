import type { MultiPolygon, Polygon, Position } from 'geojson'
import { expect, vi } from 'vitest'

import { FeatureStore } from '../../src/FeatureStore.js'
import { distanceMeters as distanceBetween } from '../../src/geometry/positions.js'
import { LocalFrame } from '../../src/localFrame.js'
import { indexMesh, isClosedMesh, meshVolume } from '../../src/mesh.js'
import type { DrawModeContext } from '../../src/modes/DrawMode.js'
import { SelectMode, type GizmoHandle } from '../../src/modes/SelectMode.js'
import { bearingDegrees, createRectangle } from '../../src/shapes.js'
import { DEFAULT_DRAW_STYLE } from '../../src/style.js'
import { featureCenter } from '../../src/transform.js'
import type { DrawFeature, DrawPointerEvent } from '../../src/types.js'

export const distanceMeters = (from: Position, to: Position): number => distanceBetween([from[0]!, from[1]!], [to[0]!, to[1]!])

export const CENTER: [number, number] = [6.6, 46.45]
/** A box mesh 1000 m across, 2000 m along (north), on the ellipsoid, 300 m tall. */
export const rectangle = (): DrawFeature => ({ ...createRectangle(CENTER, 1000, 2000, { baseHeightMeters: 0, heightMeters: 300 }), id: 'box' }) as DrawFeature

/**
 * A rectangle measured from its vertices (a flat polygon's ring, or a box mesh's top face): width (first edge), length
 * (second edge), turn (the bearing of the second edge, folded to -90°…90°) and center.
 */
export const measure = (feature: DrawFeature): { widthMeters: number; lengthMeters: number; rotationDegrees: number; center: [number, number] } => {
  const geometry = feature.geometry
  const ring = geometry.type === 'MultiPolygon' ? geometry.coordinates[0]![0]! : (geometry as Polygon).coordinates[0]!
  const rotation = (((bearingDegrees(ring[1]!, ring[2]!) % 180) + 270) % 180) - 90

  return {
    widthMeters: distanceMeters(ring[0]!, ring[1]!),
    lengthMeters: distanceMeters(ring[1]!, ring[2]!),
    rotationDegrees: rotation,
    center: featureCenter(feature),
  }
}

/** Altitudes of every position of a feature. */
export const altitudes = (feature: DrawFeature): number[] => {
  const geometry = feature.geometry
  const positions: Position[] =
    geometry.type === 'MultiPolygon'
      ? geometry.coordinates.flat(2)
      : geometry.type === 'Polygon'
        ? geometry.coordinates.flat()
        : geometry.type === 'LineString'
          ? geometry.coordinates
          : [geometry.coordinates]

  return positions.map(position => position[2]!)
}

/** Expects a mesh still closed and wound outwards, with its six faces. */
export const expectBox = (feature: DrawFeature): void => {
  const geometry = feature.geometry as MultiPolygon

  expect(geometry.coordinates).toHaveLength(6)
  const mesh = indexMesh(geometry)

  expect(mesh.vertices).toHaveLength(8)
  expect(isClosedMesh(mesh)).toBe(true)
  expect(meshVolume(mesh)).toBeGreaterThan(0)
}

/**
 * A context projecting longitude, latitude to x = (longitude - 6.6) × 10 000, y = (46.45 - latitude) × 10 000 pixels
 * (north up), heights 1 px per 10 m up the screen.
 */
export const createContext = (features: DrawFeature[], { oblique = false }: { oblique?: boolean } = {}) => {
  const store = new FeatureStore()

  store.set(features)
  const updates: DrawFeature[][] = []
  // Oblique: up also goes right on the screen, 1 px per 20 m, as seen from the south-west.
  const toScreen = ([longitude, latitude]: [number, number], heightMeters: number) => ({
    x: (longitude - CENTER[0]) * 10_000 + (oblique ? heightMeters / 20 : 0),
    y: (CENTER[1] - latitude) * 10_000 - heightMeters / 10,
  })
  const context: DrawModeContext = {
    earth: null as never,
    store,
    heights: { remember: vi.fn(), heightAt: () => 0 } as never,
    style: () => DEFAULT_DRAW_STYLE,
    createId: () => 'new',
    project: position => toScreen(position, 0),
    projectAtHeight: toScreen,
    // Seen from the south and above: farther to the north, nearer upwards.
    depthAtHeight: ([, latitude], heightMeters) => (latitude - CENTER[1]) * 111_000 - heightMeters,
    changed: vi.fn(),
    create: created => store.set(created),
    update: updated => {
      store.set(updated)
      updates.push(updated)
    },
    remove: ids => store.remove(ids),
    setCursor: vi.fn(),
    holdDoubleClickZoom: vi.fn(),
    releaseDoubleClickZoom: vi.fn(),
  }

  return { context, store, updates, toScreen }
}

/** A pointer event at screen pixels of the fake context, its ground under it at 0 m. */
export const screenEvent = (x: number, y: number, options: { shiftKey?: boolean; pointerType?: string } = {}): DrawPointerEvent => {
  return {
    screen: { xPixels: x, yPixels: y },
    geographic: [CENTER[0] + x / 10_000, CENTER[1] - y / 10_000, 0],
    pointerType: options.pointerType ?? 'mouse',
    originalEvent: { shiftKey: options.shiftKey ?? false } as MouseEvent,
  }
}

/** Where a gizmo handle is drawn (the first piece of that handle). */
export const handleOnScreen = (mode: SelectMode, handle: GizmoHandle): { x: number; y: number } => {
  const found = mode.gizmoHandles().find(each => each.handle === handle)

  if (found === undefined) {
    throw new Error(
      `no ${handle} handle among ${mode
        .gizmoHandles()
        .map(each => each.handle)
        .join(', ')}`,
    )
  }

  return found
}

/** Presses at a screen point, drags through `path` (offsets from the press) and releases at the last one. */
export const dragOnScreen = (
  mode: SelectMode,
  from: { x: number; y: number },
  path: Array<[number, number]>,
  options: { shiftKey?: boolean } = {},
): boolean => {
  const taken = mode.pointerDown(screenEvent(from.x, from.y))

  for (const [dx, dy] of path) mode.pointerMove(screenEvent(from.x + dx, from.y + dy, options))

  const [dx, dy] = path.at(-1)!

  mode.pointerUp(screenEvent(from.x + dx, from.y + dy, options))

  return taken
}

export const selectIn = (features: DrawFeature[], options: ConstructorParameters<typeof SelectMode>[0] = {}, oblique = false) => {
  const setup = createContext(features, { oblique })
  const mode = new SelectMode(options)

  mode.enter(setup.context)
  mode.setSelection([features[0]!.id])

  return { setup, mode }
}

/** Distances between every pair of a mesh's vertices, in metres, in one east-north-up frame. */
export const vertexDistances = (feature: DrawFeature): number[] => {
  const { vertices } = indexMesh(feature.geometry as MultiPolygon)
  const frame = new LocalFrame(CENTER[0], CENTER[1], 0)
  const local = vertices.map(position => frame.toLocal(position[0]!, position[1]!, position[2]!))
  const distances: number[] = []

  for (let first = 0; first < local.length; first++) {
    for (let second = first + 1; second < local.length; second++) {
      distances.push(Math.hypot(local[first]![0] - local[second]![0], local[first]![1] - local[second]![1], local[first]![2] - local[second]![2]))
    }
  }

  return distances
}

/** The altitudes of a box mesh's top face (its first). */
export const topFace = (feature: DrawFeature) => (feature.geometry as MultiPolygon).coordinates[0]![0]!.map(position => position[2]!)

export const key = (name: string): KeyboardEvent => {
  return { key: name } as KeyboardEvent
}

export const dot = (left: readonly number[], right: readonly number[]): number => {
  return left[0]! * right[0]! + left[1]! * right[1]! + left[2]! * right[2]!
}

/** A vector turned around a unit axis, counter-clockwise seen from the axis's tip (Rodrigues). */
export const rotateVector = (vector: [number, number, number], axis: [number, number, number], degrees: number): [number, number, number] => {
  const radians = (degrees * Math.PI) / 180
  const cosine = Math.cos(radians)
  const sine = Math.sin(radians)
  const cross = [axis[1] * vector[2] - axis[2] * vector[1], axis[2] * vector[0] - axis[0] * vector[2], axis[0] * vector[1] - axis[1] * vector[0]]
  const along = dot(axis, vector) * (1 - cosine)

  return [0, 1, 2].map(index => vector[index]! * cosine + cross[index]! * sine + axis[index]! * along) as [number, number, number]
}
