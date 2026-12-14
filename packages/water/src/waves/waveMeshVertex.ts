import { abs, ceil, clamp, exp2, float, floor, fract, log2, max, positionGeometry, select, smoothstep, vec3 } from 'three/tsl'
import type { Vector2 } from 'three'
import type { MeshPhysicalNodeMaterial, Node, UniformNode } from 'three/webgpu'

import { morphAt } from './waveMeshGeometry.js'
import type { WaveMeshPointGround } from './waveMeshGround.js'
import type { WaveSurf, WaveSurfGround, WaveSurfSlopeInputs } from './waveMeshSurf.js'
import type { WaveSurface } from './WaveSurface.js'

/**
 * What the vertex stage and `WaveMesh.sampleSurface` read of the mesh: its uniforms and rings, the waves, and its
 * override points (`groundAt`, `surfAt`, `surfSlope`, `interactionAt`) called through the mesh.
 *
 * @internal
 */
export interface WaveMeshStages {
  resolutionNode: UniformNode<'float', number>
  cellSize: UniformNode<'float', number>
  centre: UniformNode<'vec2', Vector2>
  curvature: UniformNode<'float', number>
  active: UniformNode<'float', number>
  shallowsWeight: UniformNode<'float', number>
  levels: number
  surface: WaveSurface
  groundAt: (plane: Node<'vec2'>) => WaveMeshPointGround
  surfAt: (plane: Node<'vec2'>, ground: WaveSurfGround, spacingMeters: Node<'float'>, fade: Node<'float'>) => WaveSurf
  surfSlope: (surf: WaveSurfSlopeInputs) => Node<'vec2'>
  interactionAt: (plane: Node<'vec2'>, spacingMeters?: Node<'float'>) => Node<'vec4'>
}

/**
 * The surface as the mesh draws it at a point of the plane: displacement (east, north, up, metres), slope (east,
 * north), the height over sea level and 1 over water.
 *
 * @internal
 */
export interface WaveMeshSurfaceSample {
  displacement: Node<'vec3'>
  slope: Node<'vec2'>
  heightAboveSeaMeters: Node<'float'>
  water: Node<'float'>
}

/**
 * What the vertex stage hands the fragments: the point of the plane before and after the waves move it, the ground, the
 * shallows' fade, the surf and the displacement.
 *
 * @internal
 */
export interface WaveMeshVertexNodes {
  plane: Node<'vec2'>
  moved: Node<'vec2'>
  ground: WaveMeshPointGround
  shallows: Node<'float'>
  surf: WaveSurf
  displacement: Node<'vec3'>
}

/**
 * `WaveMesh.sampleSurface`: the ring that draws at the point, its vertices' spacing and fades, so what a probe reads is
 * what is on screen.
 *
 * @internal
 */
export const sampleSurfaceNode = (stages: WaveMeshStages, plane: Node<'vec2'>): WaveMeshSurfaceSample => {
  const { levels } = stages
  const resolution = stages.resolutionNode as unknown as Node<'float'>
  const offset = abs(plane.sub(stages.centre))
  const distance = max(offset.x, offset.y)
  // The innermost ring that reaches the point draws it (each ring is `resolution` of its cells from centre to edge).
  const level = clamp(ceil(log2(distance.div(stages.cellSize.mul(resolution)).max(1e-6))), 0, levels - 1)
  const cell = stages.cellSize.mul(exp2(level))
  const cells = distance.div(cell)
  const morph = morphAt(cells, resolution)
  const ground = stages.groundAt(plane)
  const outerFade = select(level.greaterThan(levels - 1.5), float(1).sub(smoothstep(resolution.mul(0.5), resolution.mul(0.85), cells)), float(1)).mul(
    stages.active,
  )
  const amplitude = outerFade.mul(ground.calm)
  const spacing = cell.mul(morph.add(1)) as unknown as Node<'float'>
  const fade = outerFade.mul(stages.shallowsWeight)
  const surf = stages.surfAt(plane, ground, spacing, fade as unknown as Node<'float'>)
  // As the vertices: the interactive waves fade with the outer ring only.
  const wake = stages.interactionAt(plane, spacing).mul(outerFade)
  const displacement = stages.surface
    .sampleDisplacement(plane, spacing, ground.depthWeights)
    .mul(amplitude)
    .add(surf.displacement)
    .add(vec3(0, 0, wake.x))
  const displacementHeight = displacement.z

  return {
    displacement: displacement as unknown as Node<'vec3'>,
    slope: stages.surface.sampleSlope(plane, spacing, ground.depthWeights).mul(amplitude).add(wake.yz).add(stages.surfSlope(surf)) as unknown as Node<'vec2'>,
    // The water's level over the plane, put back over the ellipsoid's curve: over sea level at the point.
    heightAboveSeaMeters: ground.surfaceMeters
      .add(plane.dot(plane).mul(stages.curvature))
      .mul(stages.active)
      .add(displacementHeight) as unknown as Node<'float'>,
    water: ground.water,
  }
}

/**
 * `WaveMesh.buildVertexNodes`: the rings snapped to the camera, morphed between levels, and moved by the waves; sets
 * `positionNode`.
 *
 * @internal
 */
export const vertexStageNodes = (stages: WaveMeshStages, material: MeshPhysicalNodeMaterial): WaveMeshVertexNodes => {
  const { surface } = stages
  const resolution = stages.resolutionNode as unknown as Node<'float'>
  const camera = stages.centre
  const local = positionGeometry.xy
  const level = positionGeometry.z
  const cell = stages.cellSize.mul(exp2(level))
  // Each ring snaps to twice its cells: the next ring's grid, so the inner ring's even vertices sit on it.
  const centre = floor(camera.div(cell.mul(2))).mul(cell.mul(2))
  const unmorphed = centre.add(local.mul(cell))
  const distance = abs(unmorphed.sub(camera))
  const cells = max(distance.x, distance.y).div(cell)
  const morph = morphAt(cells, resolution)
  const morphed = local.sub(fract(local.mul(0.5)).mul(2).mul(morph))
  const plane = centre.add(morphed.mul(cell))
  // The outer ring flattens to the plane before its edge, where the terrain's sea takes over.
  const outer = level.greaterThan(stages.levels - 1.5)
  const amplitude = select(outer, float(1).sub(smoothstep(resolution.mul(0.5), resolution.mul(0.85), cells)), float(1))
  const ground = stages.groundAt(plane as unknown as Node<'vec2'>)
  const spacing = cell.mul(morph.add(1)) as unknown as Node<'float'>
  // The shallows only the mesh knows (the surf, and below the seafloor from the bathymetry or the shore) fade with the
  // camera's height as well as with the outer ring: the terrain's sea, which knows neither, takes over with no step.
  const shallows = amplitude.mul(stages.shallowsWeight)
  const surf = stages.surfAt(plane as unknown as Node<'vec2'>, ground, spacing, shallows as unknown as Node<'float'>)
  // The interactive waves (wakes) carry on over the shallows: a boat's wake reaches the beach.
  const wakeHeight = stages.interactionAt(plane as unknown as Node<'vec2'>, spacing).x.mul(amplitude)
  const displacement = surface
    .sampleDisplacement(plane as unknown as Node<'vec2'>, spacing, ground.depthWeights)
    .mul(amplitude.mul(ground.calm))
    .add(surf.displacement)
    .add(vec3(0, 0, wakeHeight))
  // On the water's own level: sea level with the Earth's curvature, or what the terrain draws (a lake, a geoid).
  const moved = plane.add(displacement.xy)

  material.positionNode = vec3(moved, displacement.z.add(ground.surfaceMeters))

  return { plane, moved, ground, shallows, surf, displacement }
}
