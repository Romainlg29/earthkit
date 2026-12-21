import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Vector3, type Camera } from 'three'

import type { ViewMorph } from '../../view/ViewMorph.js'
import { labelPosition } from './labelPosition.js'
import type { LabelCandidate } from './symbolTiles.js'

type SampleTerrainElevation = (longitudeRadians: number, latitudeRadians: number) => number | null

/** Terrain reads per label for occlusion, at most: from the label towards the camera, each further than the last. */
const OCCLUSION_SAMPLES_PER_LABEL = 12
/** Main-thread time one style's occlusion pass may take per placement (every 100 ms while the camera moves). */
const OCCLUSION_BUDGET_MILLISECONDS = 1
/**
 * Distance from the label of the first terrain read, and the factor between successive ones: fixed distances, so
 * the reads do not slide over a ridge as the camera moves, densest near the label where ridges hide it most.
 */
const OCCLUSION_FIRST_SAMPLE_METERS = 150
const OCCLUSION_SAMPLE_GROWTH = 1.7
/** The ground must rise this far above the ray to hide a label: coarse terrain and the label's own slope do not. */
const OCCLUSION_MARGIN_METERS = 30
/** For the height estimate along a ray: the ellipsoid's radius varies by 0.3 %, the slack covers it. */
const EARTH_RADIUS_METERS = 6371000
const OCCLUSION_ESTIMATE_SLACK_METERS = 1000
/** Higher than any summit on Earth. */
const MAXIMUM_TERRAIN_HEIGHT_METERS = 9000

const rayPoint = new Vector3()
// 3d-tiles-renderer's getPositionToCartographic writes this target's `lat`, `lon` and `height`.
const rayCartographic = { ['lat']: 0, lon: 0, height: 0 }
const cameraPoint = new Vector3()

/**
 * Whether the terrain rises above the straight line from `from` to `to` (ECEF), read at points at growing distances
 * from `to` (the label), from 150 m to about 50 km. Points without a terrain tile do not occlude.
 *
 * @internal
 * @hot
 */
export const rayHitsTerrain = (
  from: Vector3,
  to: Vector3,
  sampleTerrainElevation: SampleTerrainElevation,
  maximumTerrainHeightMeters = MAXIMUM_TERRAIN_HEIGHT_METERS,
): boolean => {
  // The ray's height above the ellipsoid, cheaply: between its ends' heights, less the chord's dip under the curved
  // Earth. Stretches above any summit are skipped without converting the point.
  const fromHeight = WGS84_ELLIPSOID.getPositionToCartographic(from, rayCartographic).height
  const toHeight = WGS84_ELLIPSOID.getPositionToCartographic(to, rayCartographic).height
  const lengthSquared = from.distanceToSquared(to)
  const length = Math.sqrt(lengthSquared)
  let distanceFromLabel = OCCLUSION_FIRST_SAMPLE_METERS

  for (let step = 0; step < OCCLUSION_SAMPLES_PER_LABEL; step++, distanceFromLabel *= OCCLUSION_SAMPLE_GROWTH) {
    // Short of the camera; the first reads skip the ground the label stands on.
    if (distanceFromLabel >= length * 0.98) break

    const fraction = 1 - distanceFromLabel / length
    const estimate = fromHeight + (toHeight - fromHeight) * fraction - (fraction * (1 - fraction) * lengthSquared) / (2 * EARTH_RADIUS_METERS)

    if (estimate > maximumTerrainHeightMeters + OCCLUSION_ESTIMATE_SLACK_METERS) continue

    rayPoint.lerpVectors(from, to, fraction)
    const cartographic = WGS84_ELLIPSOID.getPositionToCartographic(rayPoint, rayCartographic)

    if (cartographic.height > maximumTerrainHeightMeters) continue

    const ground = sampleTerrainElevation(cartographic.lon, cartographic.lat)

    if (ground !== null && ground > cartographic.height + OCCLUSION_MARGIN_METERS) return true
  }

  return false
}

/** What an occlusion pass reads from the frame. */
interface OcclusionFrame {
  camera: Camera
  view: ViewMorph
  sampleTerrainElevation: SampleTerrainElevation | null
  terrainExaggeration?: number
}

/**
 * Hides labels behind terrain for `ScreenSymbols`: samples the terrain as drawn at points along the ray from the
 * camera to each label (its anchor at its height), and marks the label occluded where the ground rises above the
 * ray. Globe only. Reads stop after `OCCLUSION_BUDGET_MILLISECONDS`; the next pass goes on from the label after the
 * last one read, so every label is read again in turn.
 *
 * @internal
 */
export class TerrainOcclusion {
  /** Where the next pass starts among the candidates. */
  cursor = 0
  /** The pass under way: whether terrain is read, what reads it, the summit height, its start and reads so far. */
  protected enabled = false
  protected sample: SampleTerrainElevation | null = null
  protected maximumTerrainHeightMeters = MAXIMUM_TERRAIN_HEIGHT_METERS
  protected startMilliseconds = 0
  protected reads = 0

  /**
   * Reads as many candidates as the budget allows, sets each candidate's `hidden`, and returns how many are occluded.
   *
   * @hot
   */
  occlude(frame: OcclusionFrame, candidates: LabelCandidate[]): number {
    const sample = frame.sampleTerrainElevation

    this.sample = sample
    this.enabled = sample !== null && frame.view.morph === 0
    this.maximumTerrainHeightMeters = MAXIMUM_TERRAIN_HEIGHT_METERS * Math.max(1, frame.terrainExaggeration ?? 1)
    cameraPoint.setFromMatrixPosition(frame.camera.matrixWorld)
    this.startMilliseconds = performance.now()
    this.reads = 0
    this.readInTurn(candidates, this.readUnread(candidates))

    let occluded = 0

    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!

      candidate.hidden = candidate.tile.layoutFailed[candidate.index] === 1 || candidate.tile.occluded[candidate.index] === 1
      occluded += candidate.tile.occluded[candidate.index]!
    }

    return occluded
  }

  /**
   * Labels never read first (a tile that just arrived); false once the budget ran out.
   *
   * @hot
   */
  protected readUnread(candidates: LabelCandidate[]): boolean {
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!

      if (candidate.tile.occlusionRead[candidate.index] === 0 && !this.read(candidate)) return false
    }

    return true
  }

  /**
   * Then the rest in turn, from where the last pass stopped, while `withinBudget`; moves the cursor on.
   *
   * @hot
   */
  protected readInTurn(candidates: LabelCandidate[], withinBudget: boolean): void {
    const count = candidates.length
    let next = count === 0 ? 0 : this.cursor % count

    if (withinBudget) {
      for (let visited = 0; visited < count; visited++) {
        if (!this.read(candidates[next]!)) break

        next = (next + 1) % count
      }
    }

    this.cursor = next
  }

  /**
   * Decides whether one label is occluded; false, reading nothing, once the budget ran out.
   *
   * @hot
   */
  protected read(candidate: LabelCandidate): boolean {
    if (this.enabled && this.reads++ % 8 === 7 && performance.now() - this.startMilliseconds > OCCLUSION_BUDGET_MILLISECONDS) return false

    const { tile, index } = candidate

    tile.occlusionRead[index] = 1
    const height = tile.heights[index]!
    const sample = this.sample

    if (!this.enabled || sample === null || Number.isNaN(height)) {
      tile.occluded[index] = 0

      return true
    }

    // The ray ends on the terrain the reads see now (the label's height may come from a coarser, sagging tile). No
    // terrain under the label: undecided, it keeps its last answer (its height may be a clamped read, and a ray from
    // under the ground would hide it).
    const ground = sample(tile.longitudes[index]!, tile.latitudes[index]!)

    if (ground === null) return true

    const end = labelPosition(tile, index, null, Math.max(height, ground) + tile.raises[index]!)

    tile.occluded[index] = rayHitsTerrain(cameraPoint, end, sample, this.maximumTerrainHeightMeters) ? 1 : 0

    return true
  }
}
