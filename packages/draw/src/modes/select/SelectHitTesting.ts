import type { Position } from 'geojson'

import {
  type FeatureMidpoint,
  featureMidpoints,
  type FeatureVertex,
  featureVertices,
  groundBox,
  groundBoxWithinReach,
  hitFeature,
  type HitTestInput,
  type VertexPath,
} from '../../editing.js'
import type { DrawFeature, DrawPointerEvent, LongitudeLatitude } from '../../types.js'
import { hitTolerancePixels } from '../DrawMode.js'
import { groundReachDegrees } from './selectHelpers.js'
import type { GroundReach } from './selectShared.js'
import type { SelectState } from './SelectState.js'

/** A vertex or midpoint handle: where it is in the feature's coordinates, and its position. */
type HandlePlace = { path: VertexPath; position: readonly number[] }

/**
 * What the select mode finds under the pointer: features, vertex handles and the ground position.
 *
 * @internal
 */
export class SelectHitTesting {
  /** Acts on the select mode's state, through it on the other collaborators. */
  constructor(protected readonly state: SelectState) {}

  /** What a hit test needs of a pointer event: the same object for the same event in the same view. */
  hitInput(event: DrawPointerEvent): HitTestInput {
    const context = this.state.context!
    const view = context.viewVersion?.()
    const cached = this.state.hitInputCache

    if (cached?.event === event && cached.view === view) return cached.input

    const ground = event.geographic
    const fallbackHeight = ground?.[2] ?? 0
    const input: HitTestInput = {
      ground: ground === null ? ([Number.NaN, Number.NaN] as LongitudeLatitude) : ([ground[0], ground[1]] as LongitudeLatitude),
      screen: { x: event.screen.xPixels, y: event.screen.yPixels },
      tolerancePixels: hitTolerancePixels(event.pointerType),
      project: (position: Position, aboveMeters = 0) => {
        const longitudeLatitude: LongitudeLatitude = [position[0]!, position[1]!]

        if (position.length > 2 && Number.isFinite(position[2])) return context.projectAtHeight(longitudeLatitude, position[2]! + aboveMeters)

        if (aboveMeters === 0) return context.project(longitudeLatitude, fallbackHeight)

        return context.projectAtHeight(longitudeLatitude, context.heights.heightAt(position[0]!, position[1]!, fallbackHeight) + aboveMeters)
      },
    }

    // Without a view version a camera move cannot be told: nothing kept.
    this.state.hitInputCache = view === undefined ? null : { event, view, input }

    return input
  }

  /** A line's or polygon's vertices and edges' middles, kept per feature version. */
  vertexHandlesOf(feature: DrawFeature): { vertices: readonly FeatureVertex[]; midpoints: readonly FeatureMidpoint[] } {
    let handles = this.state.vertexHandlesCache.get(feature)

    if (handles === undefined) {
      handles = { vertices: featureVertices(feature), midpoints: featureMidpoints(feature) }
      this.state.vertexHandlesCache.set(feature, handles)
    }

    return handles
  }

  /**
   * The feature a tap selects: the nearest point or line within reach, else a polygon: one containing the tap before
   * one whose outline is only near it, and the last drawn (on top) among equals.
   */
  featureAt(event: DrawPointerEvent): DrawFeature | null {
    const context = this.state.context

    if (context === null) return null

    const input = this.hitInput(event)
    // Draped features whose box is out of reach of the tap are skipped unprojected: a tap on a large data set
    // projects only the features near it.
    const reach = groundReachDegrees(input)
    const found = this.nearestFeature(input, reach)

    // In a tilted view, ground in front of the tapped ground (a ridge's crest) may be drawn within reach while lying
    // far from it: a tap that found nothing there tests every feature.
    if (found === null && reach?.tilted === true) return this.nearestFeature(input, null)

    return found
  }

  /** The best feature under a tap, among those whose box is within `reach` (all of them without one). */
  nearestFeature(input: HitTestInput, reach: GroundReach | null): DrawFeature | null {
    let best: { feature: DrawFeature; rank: number; distance: number } | null = null

    for (const feature of this.state.context!.store.values()) {
      if (reach !== null && outOfReach(feature, input, reach)) continue

      const distance = hitFeature(feature, input)

      if (distance === null) continue

      const rank = hitRank(feature, distance)

      if (best === null || rank < best.rank || (rank === best.rank && (rank === 1 ? true : distance <= best.distance))) best = { feature, rank, distance }
    }

    return best?.feature ?? null
  }

  /** The selected feature under a press (as dragged so far), or null. */
  selectedFeatureAt(event: DrawPointerEvent): DrawFeature | null {
    const context = this.state.context

    if (context === null) return null

    const input = this.hitInput(event)

    for (const id of this.state.selection) {
      const feature = context.store.get(id)

      if (feature !== undefined && hitFeature(feature, input) !== null) return feature
    }

    return null
  }

  /** The vertex or midpoint handle of a selected feature under a press, nearest first. */
  handleAt(
    event: DrawPointerEvent,
  ): { kind: 'vertex' | 'midpoint'; featureId: string; path: VertexPath; position: LongitudeLatitude; heightMeters: number | null } | null {
    const context = this.state.context

    if (context === null) return null

    const input = this.hitInput(event)
    let best: {
      kind: 'vertex' | 'midpoint'
      featureId: string
      path: VertexPath
      position: LongitudeLatitude
      heightMeters: number | null
      distance: number
    } | null = null
    const consider = (kind: 'vertex' | 'midpoint', featureId: string, handle: HandlePlace, heightMeters: number | null) => {
      const longitude = handle.position[0]!
      const latitude = handle.position[1]!
      // Where it is drawn: at its altitude, or on the terrain.
      const screen = heightMeters === null ? input.project([longitude, latitude]) : context.projectAtHeight([longitude, latitude], heightMeters)

      if (screen === null) return

      // Vertices win ties over midpoints, so a short edge's vertices stay reachable.
      const distance = Math.hypot(screen.x - input.screen.x, screen.y - input.screen.y) + (kind === 'midpoint' ? 0.5 : 0)

      if (distance <= input.tolerancePixels && (best === null || distance < best.distance)) {
        best = { kind, featureId, path: handle.path, position: [longitude, latitude], heightMeters, distance }
      }
    }

    for (const id of this.state.selection) {
      const feature = context.store.get(id)

      if (feature === undefined || !this.state.mode.showsVertexHandles(feature)) continue

      const { vertices, midpoints } = this.vertexHandlesOf(feature)

      for (const vertex of vertices) {
        consider('vertex', id, vertex, vertex.position.length > 2 && Number.isFinite(vertex.position[2]) ? vertex.position[2]! : null)
      }

      for (const midpoint of midpoints) consider('midpoint', id, midpoint, midpoint.heightMeters ?? null)
    }

    return best
  }

  /**
   * The position at `heightMeters` whose projection is at screen pixels `targetX`, `targetY`, found by Newton steps on
   * the screen from `start`. Null when it is hidden or cannot be found (the pointer over the horizon).
   */
  positionUnderPointer(targetX: number, targetY: number, heightMeters: number, start: LongitudeLatitude): LongitudeLatitude | null {
    const context = this.state.context

    if (context === null) return null

    const step = 1e-6
    let longitude = start[0]
    let latitude = start[1]

    for (let iteration = 0; iteration < 6; iteration++) {
      const here = context.projectAtHeight([longitude, latitude], heightMeters)

      if (here === null) return null

      const errorX = targetX - here.x
      const errorY = targetY - here.y

      if (Math.abs(errorX) + Math.abs(errorY) < 0.05) break

      const east = context.projectAtHeight([longitude + step, latitude], heightMeters)
      const north = context.projectAtHeight([longitude, latitude + step], heightMeters)

      if (east === null || north === null) return null

      // Pixels per degree of longitude and of latitude.
      const xLongitude = (east.x - here.x) / step
      const yLongitude = (east.y - here.y) / step
      const xLatitude = (north.x - here.x) / step
      const yLatitude = (north.y - here.y) / step
      const determinant = xLongitude * yLatitude - xLatitude * yLongitude

      if (!(Math.abs(determinant) > 1e-12)) return null

      // A step at most 10° long: far beyond that the linear guess means nothing.
      const deltaLongitude = Math.max(-10, Math.min(10, (yLatitude * errorX - xLatitude * errorY) / determinant))
      const deltaLatitude = Math.max(-10, Math.min(10, (xLongitude * errorY - yLongitude * errorX) / determinant))

      longitude += deltaLongitude
      latitude = Math.max(-89.999, Math.min(89.999, latitude + deltaLatitude))
    }

    const reached = context.projectAtHeight([longitude, latitude], heightMeters)

    return reached !== null && Math.hypot(reached.x - targetX, reached.y - targetY) < 2 ? [longitude, latitude] : null
  }
}

/** Whether a draped feature's box is out of the tap's reach on the ground, so it is skipped unprojected. */
const outOfReach = (feature: DrawFeature, input: HitTestInput, reach: GroundReach): boolean => {
  const box = groundBox(feature)

  return box !== null && !groundBoxWithinReach(box, input.ground, reach.longitudeDegrees, reach.latitudeDegrees)
}

/** 0: points and lines, 1: polygons and meshes containing the tap, 2: those whose outline is near it. */
const hitRank = (feature: DrawFeature, distance: number): number => {
  if (feature.geometry.type === 'Point' || feature.geometry.type === 'LineString') return 0

  return distance === 0 ? 1 : 2
}
