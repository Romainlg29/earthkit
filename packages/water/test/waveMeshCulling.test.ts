import { DoubleSide, Frustum, Group, Matrix4, PerspectiveCamera, Vector2, Vector3 } from 'three'
import { vec3 } from 'three/tsl'
import { describe, expect, it } from 'vitest'

import { WaveMesh } from '../src/waves/WaveMesh.js'
import { WATER_INDEX_OF_REFRACTION, WAVE_MESH_LOOK_AHEAD_HEIGHTS, WAVE_MESH_LOOK_AHEAD_SHARE } from '../src/waves/waveMeshDefinitions.js'
import { lookAhead, type WaveMeshBlock } from '../src/waves/waveMeshGeometry.js'
import { WaveSurface } from '../src/waves/WaveSurface.js'
import { laidSurface, openOcean, shade, webgpu } from './helpers/meshFixtures.js'

/** A mesh laid 30 m over the sea at longitude 0, latitude 0, updated for a camera looking towards `east`, `north` and `up`. */
const culledFor = (east: number, north: number, up: number, heightMeters = 30) => {
  const renderer = webgpu()
  const surface = new WaveSurface()

  surface.setSeaState(openOcean)
  const earth = new Group()

  earth.updateMatrixWorld()
  const camera = new PerspectiveCamera(50, 1, 0.1, 100_000)

  // In ECEF there, up is +x, east +y and north +z.
  camera.position.set(6378137 + heightMeters, 0, 0)
  camera.up.set(1, 0, 0)
  camera.lookAt(camera.position.x + up, east, north)
  camera.updateMatrixWorld()
  surface.update(0.016, camera, earth, renderer)
  const mesh = new WaveMesh(surface, shade)

  earth.add(mesh.mesh)
  mesh.update(true, { renderer, terrain: null, earth, camera })
  const geometry = mesh.mesh.geometry
  const blocks = geometry.userData.blocks as WaveMeshBlock[]
  const drawn = (block: WaveMeshBlock) => geometry.groups.some(group => block.start >= group.start && block.start < group.start + group.count)

  return { mesh, geometry, blocks, drawn, camera }
}
/** How far north of the plane's anchor a block reaches, metres, as its ring snaps. */
const northEdge = (mesh: WaveMesh, block: WaveMeshBlock): number => {
  const cell = (mesh as unknown as { cellSize: { value: number } }).cellSize.value * 2 ** block.level

  return Math.floor(mesh.centre.value.y / (2 * cell)) * 2 * cell + block.maximumY * cell
}

describe('wave mesh culling', () => {
  it('skips the blocks behind the camera and keeps those it looks at', () => {
    const north = culledFor(0, 1000, 0)

    expect(north.mesh.mesh.visible).toBe(true)
    // The finest ring lies ahead, in view.
    for (const block of north.blocks.filter(block => block.level === 0)) expect(north.drawn(block)).toBe(true)

    // Well behind the camera (south of it), nothing.
    const behind = north.blocks.filter(block => northEdge(north.mesh, block) < -1000)

    expect(behind.length).toBeGreaterThan(0)
    for (const block of behind) expect(north.drawn(block)).toBe(false)

    const drawnCount = north.geometry.groups.reduce((sum, group) => sum + group.count, 0)

    expect(drawnCount).toBeLessThan(north.geometry.getIndex()!.count)
    expect(drawnCount).toBeGreaterThan(0)
    // Looking south instead: those blocks come into view.
    const south = culledFor(0, -1000, 0)

    expect(behind.some(block => south.drawn(block))).toBe(true)
  })
})

describe('wave mesh culling, blocks in view', () => {
  it('never skips a block whose sea is in view, from low or high, looking level or down', () => {
    const point = new Vector3()
    const frustum = new Frustum()

    for (const [heightMeters, up] of [
      [30, 0],
      [30, -1000],
      [1300, -200],
      [1300, -2000],
    ] as const) {
      const { mesh, blocks, drawn, camera } = culledFor(0, 1000, up, heightMeters)

      frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
      const world = mesh.mesh.matrix.clone().premultiply(mesh.mesh.parent!.matrixWorld)
      const curvature = (mesh as unknown as { curvature: { value: number } }).curvature.value
      const cellSize = (mesh as unknown as { cellSize: { value: number } }).cellSize.value
      let seen = 0

      for (const block of blocks) {
        const cell = cellSize * 2 ** block.level
        const centreX = Math.floor(mesh.centre.value.x / (2 * cell)) * 2 * cell
        const centreY = Math.floor(mesh.centre.value.y / (2 * cell)) * 2 * cell
        let inView = false

        // The block's flat sea, bent with the Earth, sampled every few cells.
        for (let x = block.minimumX; x <= block.maximumX && !inView; x += 2) {
          for (let y = block.minimumY; y <= block.maximumY && !inView; y += 2) {
            const east = centreX + x * cell
            const north = centreY + y * cell

            inView = frustum.containsPoint(point.set(east, north, -(east * east + north * north) * curvature).applyMatrix4(world))
          }
        }

        if (!inView) continue

        seen++
        expect(drawn(block), `level ${block.level} block at ${block.minimumX}, ${block.minimumY}, ${heightMeters} m up`).toBe(true)
      }

      expect(seen).toBeGreaterThan(0)
    }
  })
})

describe('wave mesh culling, merging', () => {
  it('merges adjacent blocks in view into one group', () => {
    const { geometry, blocks, drawn } = culledFor(1000, 0, -1000)
    const groups = geometry.groups

    expect(groups.length).toBeGreaterThan(0)
    expect(groups.length).toBeLessThan(blocks.filter(block => drawn(block)).length)
    for (let index = 1; index < groups.length; index++) {
      // Runs never touch: adjacent ones were merged.
      expect(groups[index]!.start).toBeGreaterThan(groups[index - 1]!.start + groups[index - 1]!.count)
    }

    // Each group is a whole run of blocks.
    for (const group of groups) {
      const covered = blocks.filter(block => block.start >= group.start && block.start < group.start + group.count)

      expect(covered.reduce((sum, block) => sum + block.count, 0)).toBe(group.count)
    }
  })
})

describe('lookAhead', () => {
  it('centres the rings ahead along the view, never past a few camera heights, and under a camera looking down', () => {
    const camera = new Vector2(100, -50)
    const target = new Vector2()

    // Looking east, 45° down from 10 m: the view meets the sea 10 m ahead.
    lookAhead(camera, new Vector3(1, 0, -1).normalize(), 10, target)
    expect(target.x).toBeCloseTo(100 + 10 * WAVE_MESH_LOOK_AHEAD_SHARE, 9)
    expect(target.y).toBeCloseTo(-50, 9)
    // Looking north at the horizon: as far as the bottom of the view allows.
    lookAhead(camera, new Vector3(0, 1, 0), 10, target)
    expect(target.y).toBeCloseTo(-50 + 10 * WAVE_MESH_LOOK_AHEAD_HEIGHTS, 9)
    lookAhead(camera, new Vector3(0, 0, -1), 10, target)
    expect(target.equals(camera)).toBe(true)
  })
})

describe('wave mesh material', () => {
  it('reflects as water does, and glows with the light its shading scatters', () => {
    const plain = new WaveMesh(laidSurface(30), shade)

    expect(plain.material.ior).toBe(WATER_INDEX_OF_REFRACTION)
    expect(plain.material.metalness).toBe(0)
    // Both sides: a crest over the camera shows its underside rather than a hole.
    expect(plain.material.side).toBe(DoubleSide)
    const glow = vec3(0, 0.1, 0.2)
    let seen: Parameters<ConstructorParameters<typeof WaveMesh>[1]>[2] | undefined
    const glowing = new WaveMesh(laidSurface(30), (_waves, _ground, view) => {
      seen = view

      return { ...shade(), emissive: glow }
    })

    expect(glowing.material.emissiveNode).not.toBeNull()
    expect(seen?.significantWaveHeightMeters).toBe(glowing.significantWaveHeightMeters)
  })
})
