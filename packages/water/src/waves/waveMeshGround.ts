import { float, max, mix, smoothstep } from 'three/tsl'
import type { Node, UniformNode } from 'three/webgpu'

import { breakingFactorNode, WAVE_UNKNOWN_DEPTH_METERS } from './depth.js'
import type { WaveDepthCache, WaveGround, WaveShore } from './WaveDepthCache.js'
import type { WaveSeafloor } from './waveMeshDefinitions.js'
import type { WaveSurface } from './WaveSurface.js'

/**
 * What the ground under the mesh reads of `WaveMesh`: its uniforms, the ground map and the waves.
 *
 * @internal
 */
export interface WaveMeshGroundNodes {
  curvature: UniformNode<'float', number>
  depthWeight: UniformNode<'float', number>
  seafloorSlope: UniformNode<'float', number>
  seafloorFromShore: UniformNode<'float', number>
  shallowsWeight: UniformNode<'float', number>
  significantWaveHeightMeters: UniformNode<'float', number>
  ground: WaveDepthCache
  surface: WaveSurface
}

/**
 * The ground at a point of the mesh: the cache's, with the shore, the depths and how much the waves keep there.
 *
 * @internal
 */
export type WaveMeshPointGround = WaveGround & {
  calm: Node<'float'>
  depthWeights: Node<'float'>[]
  waveDepthMeters: Node<'float'>
  shore: WaveShore
  shallowMeters: Node<'float'>
  seafloor: WaveSeafloor
}

/** The depth taken where neither the terrain nor a shore gives one, metres: deep enough that no wave feels the bottom. */
const UNKNOWN_SHALLOW_METERS = WAVE_UNKNOWN_DEPTH_METERS

/**
 * `WaveMesh.groundAt`: the water's level, whether it is water, its depth, and how much the waves keep there.
 *
 * @internal
 */
export const groundAtNode = (nodes: WaveMeshGroundNodes, plane: Node<'vec2'>): WaveMeshPointGround => {
  const bend = plane.dot(plane).mul(nodes.curvature).negate() as unknown as Node<'float'>
  const ground = nodes.ground.sample(plane, bend)
  const shore = nodes.ground.sampleShore(plane)
  // Elevation models fill the sea with sea level where they hold no depth (as for the seafloor's colour): no depth there,
  // and none for water above sea level (a lake), whose depth the elevation does not give. There, a beach's slope from
  // the nearest shore stands for it (very deep where no shore is in reach).
  const elevationKnown = smoothstep(0.05, 0.5, ground.depthMeters).mul(nodes.depthWeight).mul(ground.known)
  // The bathymetry (`Water.bathymetry`), where its tiles are drawn: measured from the water's own level, so a lake's
  // depth comes out right. A model that holds only the water's surface there (most DEMs over lakes) gives no depth.
  const bathymetry = nodes.ground.sampleSeafloor(plane)
  const bathymetryDepth = max(ground.surfaceMeters.sub(bend).sub(bathymetry.elevationMeters), 0)
  const bathymetryKnown = bathymetry.known.mul(smoothstep(0.05, 0.5, bathymetryDepth))
  // The bathymetry's depth wins as it becomes known, blended in so its tiles streaming in leave no step.
  const depthKnown = max(elevationKnown, bathymetryKnown)
  const measuredMeters = mix(ground.depthMeters, bathymetryDepth, bathymetryKnown.div(max(depthKnown, 1e-4))) as unknown as Node<'float'>
  const sloping = float(UNKNOWN_SHALLOW_METERS).add(max(shore.distanceMeters, 0).mul(nodes.seafloorSlope).sub(UNKNOWN_SHALLOW_METERS).mul(shore.known))
  const shallowMeters = sloping.add(measuredMeters.sub(sloping).mul(depthKnown)) as unknown as Node<'float'>
  // The seafloor shown through the water: the bathymetry's or the terrain's where they hold the depth, else the shore's
  // slope; the bathymetry's fades with `shallowsWeight`. See docs/spike/SPIKE.md, "WaveMesh: the seafloor shown through the water".
  const bathymetryShown = bathymetryKnown.mul(nodes.shallowsWeight)
  const shownKnown = max(elevationKnown, bathymetryShown)
  const shownMeters = mix(ground.depthMeters, bathymetryDepth, bathymetryShown.div(max(shownKnown, 1e-4)))
  const seafloor: WaveSeafloor = {
    depthMeters: mix(max(shore.distanceMeters, 0).mul(nodes.seafloorSlope), shownMeters, shownKnown) as unknown as Node<'float'>,
    elevationWeight: elevationKnown as unknown as Node<'float'>,
    shoreWeight: max(bathymetryKnown, shore.known.mul(nodes.seafloorFromShore)) as unknown as Node<'float'>,
  }
  // The depth shapes each cascade (the TMA spectrum for the wind's sea, shoaling for the swell), where the terrain or
  // the bathymetry gives it only. The beach's slope stands for it for the surf alone: the shore map it comes from is
  // redrawn as the camera moves, and the open sea must not change with it.
  const waveDepth = float(UNKNOWN_SHALLOW_METERS).add(measuredMeters.sub(UNKNOWN_SHALLOW_METERS).mul(depthKnown)) as unknown as Node<'float'>
  const depthWeights = nodes.surface.depthWeights(waveDepth)
  // Then the waves break where the sea they make stands taller than `WAVE_BREAKING_DEPTH_RATIO` of the depth: calmed
  // there, on its height after the depth shaped it, so the two never damp it twice.
  const shapedHeight = nodes.significantWaveHeightMeters.mul(nodes.surface.depthShapedHeightRatio(depthWeights)) as unknown as Node<'float'>
  const shallows = breakingFactorNode(waveDepth, shapedHeight)
  const atShore = smoothstep(0.5, 1, ground.water)

  return { ...ground, shore, shallowMeters, seafloor, depthWeights, waveDepthMeters: waveDepth, calm: shallows.mul(atShore) as unknown as Node<'float'> }
}
