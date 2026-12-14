import { dFdx, dFdy, float, Fn, fwidth, If, int, max, min, mix, smoothstep, sqrt, struct, vec2, vec3, vec4 } from 'three/tsl'
import type { Vector2, Vector3, Vector4 } from 'three'
import type { Node, TextureNode, UniformNode } from 'three/webgpu'

import { cascadeDepthWeightNode } from './depth.js'
import { FOAM_TEXTURE_CELLS } from './foamTexture.js'
import { cascadeMipLevelNode, filteredSlopeVarianceNode } from './slopeFiltering.js'
import { tileVariationWeightsNode, WAVE_TILE_VARIATION_OFFSET, WAVE_TILE_VARIATION_SCALE } from './tileVariation.js'
import type { WaveCascade } from './WaveField.js'
import type { WaveSurfaceNodes } from './waveSurfaceDefinitions.js'

/** How a point of the plane changes across a pixel (dFdx, dFdy), metres: what textures read inside a branch need. */
interface PlaneGradients {
  x: Node<'vec2'>
  y: Node<'vec2'>
}

/**
 * A pixel's footprint on the plane: metres it spans, the footprint its mip levels follow, and its gradients.
 *
 * @internal
 */
export interface PixelFootprint {
  footprint: Node<'float'>
  mipFootprint: Node<'float'>
  gradients: PlaneGradients
}

/**
 * How a cascade is shaped where it is read: its fade and, given the water's depth, its depth weight.
 *
 * @internal
 */
export interface CascadeShaping {
  fade: Node<'float'>
  depthWeight: Node<'float'> | undefined
}

/**
 * The cascades summed at a point (`WaveSurfaceSampling.sumCascades`).
 *
 * @internal
 */
export interface CascadeSums {
  slope: Node<'vec2'>
  stretch: Node<'vec2'>
  shear: Node<'float'>
  left: Node<'float'>
  bubbles: Node<'float'>
  present: Node<'float'>
  resolved: Node<'float'>
  total: Node<'float'>
}

/**
 * What `WaveSurfaceSampling` reads of `WaveSurface`: its uniforms and samplers, and the cascades of the field drawn now.
 *
 * @internal
 */
export interface WaveSurfaceSamplingNodes {
  weight: UniformNode<'float', number>
  whitecapCoverage: UniformNode<'float', number>
  whitecapScore: UniformNode<'float', number>
  unresolvedMeanSquareSlope: UniformNode<'float', number>
  choppiness: UniformNode<'float', number>
  downwind: UniformNode<'vec2', Vector2>
  streakStretch: UniformNode<'float', number>
  spume: UniformNode<'float', number>
  foamFromWaves: UniformNode<'float', number>
  slopeFiltering: UniformNode<'float', number>
  farWeight: UniformNode<'float', number>
  surfaceSampler: TextureNode
  foldSampler: TextureNode
  foamSampler: TextureNode
  foamPatternSampler: TextureNode
  east: UniformNode<'vec3', Vector3>
  north: UniformNode<'vec3', Vector3>
  texelSizes: readonly UniformNode<'float', number>[]
  meanSquareSlopes: readonly UniformNode<'float', number>[]
  cascadeDepthSpectra: readonly UniformNode<'vec4', Vector4>[]
  detailWeight: UniformNode<'float', number>
  cascades: () => readonly WaveCascade[]
}

/**
 * How much smaller than the smallest cascade the close-up ripples are drawn: two scales that never line up, so the
 * detail does not repeat visibly. With 256 texels on the GPU, the finest texel is a few millimetres.
 */
export const WAVE_DETAIL_SCALES = [3.7, 6.3] as const
/** The detail layers' turns from the wind, radians: their own directions, as capillary ripples have. */
const WAVE_DETAIL_ANGLES_RADIANS = [0.9, 2.3] as const

/**
 * Between which levels of its mip chain the largest cascade, filtered, fades out on the GPU path (`computeFarWaves`):
 * 5 to 7, a pixel spanning 100 to 400 m at 256 texels a side, where the slope variance it leaves inside a pixel is
 * nearly all of it and the roughness alone draws the same sea.
 */
export const WAVE_FILTERED_FADE_LEVELS = [5, 7] as const

/** What `WaveSurface.sampleWaves` reads in its branch: the packed waves and the bubbles. */
const WaveSamplesStruct = /*#__PURE__*/ struct({ packed: 'vec4', bubbles: 'float' }, 'WaveSamples')

/** The foam streaks' width, metres: the bands foam is blown into, as seen in a gale. */
const FOAM_STREAK_WIDTH_METERS = 6
/** How far beyond the breaking crests the spume reaches, in the Jacobian's standard deviations. */
const WAVE_SPUME_REACH = 1.2
/** How white the spume is at its fullest. */
const WAVE_SPUME_OPACITY = 0.7
/** The size of the foam's bubbly cells, metres. */
const FOAM_CELL_METERS = 0.6
/** One tile of the foam texture, metres. */
const FOAM_TILE_METERS = FOAM_CELL_METERS * FOAM_TEXTURE_CELLS

/**
 * `WaveSurface`'s waves read in shaders: the fragments' slopes, foam and bubbles, the vertices' displacement, the slopes
 * and curvature elsewhere. Its protected methods are the override points `WaveSurface` had (`computeWaves` and the
 * others). See docs/spike/SPIKE.md, "WaveSurface: sampling the waves".
 *
 * @internal
 */
export class WaveSurfaceSampling {
  protected readonly nodes: WaveSurfaceSamplingNodes

  constructor(nodes: WaveSurfaceSamplingNodes) {
    this.nodes = nodes
  }

  /**
   * The waves at a point of the plane (metres east and north of the anchor), in a fragment shader: each cascade read at
   * the mip level of the fragment's footprint, the slope variance inside the pixel given back to the roughness. It samples
   * only where the waves show and `where` holds; with `depthMeters`, each cascade's slopes scale by its `depthWeights`, at
   * most 1. See docs/spike/SPIKE.md, "WaveSurface: sampling the waves".
   */
  sampleWaves(plane: Node<'vec2'>, where?: Node<'bool'>, depthMeters?: Node<'float'>): WaveSurfaceNodes {
    // Metres a pixel spans on the plane, and its derivatives: taken here, where every pixel runs, as the branch below
    // may not run for its neighbours.
    const footprint = max(fwidth(plane.x), fwidth(plane.y)) as unknown as Node<'float'>
    const gradients: PlaneGradients = { x: dFdx(plane) as unknown as Node<'vec2'>, y: dFdy(plane) as unknown as Node<'vec2'> }
    // Past twice the largest cascade's texel every cascade has faded out, or on the GPU path all but the largest, read
    // filtered on its own (`computeFarWaves`) until its waves are lost in the roughness too: nothing to sample beyond.
    const visible = this.nodes.weight.greaterThan(0).and(footprint.lessThan(this.nodes.texelSizes[0]!.mul(2)))
    const condition = where === undefined ? visible : visible.and(where)
    const farVisible = this.nodes.farWeight
      .greaterThan(0)
      .and(this.nodes.slopeFiltering.greaterThan(0.5))
      .and(footprint.lessThan(this.nodes.texelSizes[0]!.mul(2 ** WAVE_FILTERED_FADE_LEVELS[1])))
    const farCondition = where === undefined ? farVisible : farVisible.and(where)
    // Slope east and north, the slope variance drawn and the foam, then the bubbles; without waves, the whitecap share
    // spread evenly as foam, and no bubbles.
    const sampled = Fn(() => {
      const result = vec4(0, 0, 0, this.nodes.whitecapCoverage).toVar()
      const bubbles = float(0).toVar()
      // The footprint the mip levels follow, as the hardware takes it (the longer of the pixel's two steps on the
      // plane): declared before the branch, so every pixel of a quad takes it.
      const mipFootprint = max(gradients.x.length(), gradients.y.length()).toVar() as unknown as Node<'float'>

      If(condition, () => {
        const waves = this.computeWaves(plane, { footprint, mipFootprint, gradients }, depthMeters)

        result.assign(waves.packed)
        bubbles.assign(waves.bubbles)
      }).ElseIf(farCondition, () => {
        result.assign(this.computeFarWaves(plane, footprint, mipFootprint, depthMeters))
      })

      return WaveSamplesStruct(result, bubbles)
    })() as unknown as { toVar(): { get(member: 'packed'): Node<'vec4'>; get(member: 'bubbles'): Node<'float'> } }
    const samples = sampled.toVar()
    const packed = samples.get('packed')

    return {
      plane,
      slope: packed.xy as unknown as Node<'vec2'>,
      resolvedMeanSquareSlope: packed.z as unknown as Node<'float'>,
      east: this.nodes.east as unknown as Node<'vec3'>,
      north: this.nodes.north as unknown as Node<'vec3'>,
      foam: packed.w as unknown as Node<'float'>,
      bubbles: samples.get('bubbles'),
    }
  }

  /**
   * Foam of a density (0 to 1) broken into the foam's bubbly patches at a point of the plane, in a fragment shader, as
   * the whitecaps are: thin foam clears into a web, then wisps; far away, the density itself. Without `detail`, the
   * density as given. Call it where every pixel runs (it takes the plane's derivatives).
   */
  patternFoam(plane: Node<'vec2'>, density: Node<'float'>): Node<'float'> {
    const footprint = max(fwidth(plane.x), fwidth(plane.y)) as unknown as Node<'float'>
    const gradients: PlaneGradients = { x: dFdx(plane) as unknown as Node<'vec2'>, y: dFdy(plane) as unknown as Node<'vec2'> }

    return Fn(() => {
      const foam = float(density).toVar()

      If(this.nodes.detailWeight.greaterThan(0.5), () => {
        foam.assign(this.foamPattern(plane, footprint, density, gradients))
      })

      return foam
    })() as unknown as Node<'float'>
  }

  /**
   * The waves at a point of the plane, packed (slope east and north, the slope variance drawn, the foam), and the bubbles
   * under the surface, inside a branch: textures read at an explicit level (each cascade's from the pixel's
   * `mipFootprint`, metres), or by the gradients taken before it.
   */
  protected computeWaves(plane: Node<'vec2'>, pixel: PixelFootprint, depthMeters?: Node<'float'>): { packed: Node<'vec4'>; bubbles: Node<'float'> } {
    const { footprint, gradients } = pixel
    const depthWeights = depthMeters === undefined ? undefined : this.depthWeights(depthMeters).map(weight => min(weight, 1) as unknown as Node<'float'>)
    const sums = this.sumCascades(plane, pixel, depthWeights)
    const breaking = this.breakingFoam(sums)
    // The close-up ripples and the foam's cells only with `detail`: skipped, not just weighted away, without it.
    const detailSlope = vec2(0).toVar()
    const detailMeanSquareSlope = float(0).toVar()

    If(this.nodes.detailWeight.greaterThan(0.5), () => {
      const ripples = this.sampleDetail(plane, footprint)

      detailSlope.assign(ripples.slope)
      detailMeanSquareSlope.assign(ripples.meanSquareSlope)
    })
    // Crests breaking now, and the foam left where they broke, fading.
    const lingering = sums.left.div(max(sums.present, 1e-8))
    // The foam left behind is blown into streaks along the wind; fresh breakers stay whole.
    const density = max(breaking, lingering.mul(this.foamStreaks(plane, footprint, gradients)))
    // Where the waves fade out, their foam gives way to the whitecap share spread evenly.
    const drawnShare = sums.present.div(max(sums.total, 1e-8)).mul(this.nodes.foamFromWaves)
    const patterned = float(density as Node<'float'>).toVar()

    If(this.nodes.detailWeight.greaterThan(0.5), () => {
      patterned.assign(this.foamPattern(plane, footprint, density as Node<'float'>, gradients))
    })
    const foam = mix(this.nodes.whitecapCoverage, patterned, drawnShare)
    // The bubbles only where the waves are drawn: a close-up glow, faded out with them.
    const bubbleCloud = sums.bubbles.div(max(sums.present, 1e-8)).mul(drawnShare)
    const totalSlope = sums.slope.add(detailSlope)

    return {
      packed: vec4(totalSlope, sums.resolved.add(detailMeanSquareSlope), foam) as unknown as Node<'vec4'>,
      bubbles: bubbleCloud as unknown as Node<'float'>,
    }
  }

  /**
   * The cascades summed at a point of the plane: their slopes, the displacement's derivatives, the slope variance drawn,
   * and the foam and bubbles they left weighted by the slope variance each brings here (`present`).
   */
  protected sumCascades(plane: Node<'vec2'>, pixel: PixelFootprint, depthWeights: Node<'float'>[] | undefined): CascadeSums {
    const { nodes } = this
    const { footprint, mipFootprint } = pixel
    // With the textures filtered, every cascade stays to the edge of this branch (the largest cascade's fade), its
    // variance moving to the roughness texel by texel; the largest carries on past it (`computeFarWaves`).
    const edgeFade = this.cascadeFade(0, footprint).toVar() as unknown as Node<'float'>
    let slope: Node = vec2(0)
    // ∂Dx/∂x, ∂Dy/∂y and ∂Dx/∂y of the displacement, summed over the cascades.
    let stretch: Node = vec2(0)
    let shear: Node = float(0)
    let left: Node = float(0)
    let bubbles: Node = float(0)
    let present: Node = float(0)
    let resolved: Node = float(0)
    let total: Node = float(0)
    const cascades = nodes.cascades()

    for (let index = 0; index < cascades.length; index++) {
      // The foam's fade, and the slopes': the same but for the largest cascade's, which filtered goes on past this branch.
      const fade = mix(this.cascadeFade(index, footprint), edgeFade, nodes.slopeFiltering).toVar() as unknown as Node<'float'>
      // Filtered, the largest cascade's slopes carry on into `computeFarWaves` at `farWeight`: the same here, so no seam.
      const slopeFade = index === 0 ? (mix(fade, nodes.farWeight, nodes.slopeFiltering) as unknown as Node<'float'>) : fade
      // The depth scales the cascade's waves, so their slopes and the displacement's derivatives; the variance it takes
      // away is gone from the sea, not left to the roughness, so the variance drawn keeps the fade alone.
      const depthWeight = depthWeights?.[index]
      const shaped = this.weighted(slopeFade, depthWeight)
      const { surface, foamAndShear, drawnMeanSquareSlope } = this.sampleFilteredCascade(index, plane, mipFootprint, { fade: slopeFade, depthWeight })

      slope = (slope as Node<'vec2'>).add(surface.xy.mul(shaped))
      stretch = (stretch as Node<'vec2'>).add(surface.zw.mul(shaped))
      shear = (shear as Node<'float'>).add(foamAndShear.y.mul(shaped))
      resolved = (resolved as Node<'float'>).add(drawnMeanSquareSlope)
      const brought = nodes.meanSquareSlopes[index]!.mul(fade.mul(fade))

      present = (present as Node<'float'>).add(brought)
      left = (left as Node<'float'>).add(foamAndShear.x.mul(brought))
      bubbles = (bubbles as Node<'float'>).add(foamAndShear.z.mul(brought))
      total = (total as Node<'float'>).add(nodes.meanSquareSlopes[index]!)
    }

    return {
      slope: slope as Node<'vec2'>,
      stretch: stretch as Node<'vec2'>,
      shear: shear as Node<'float'>,
      left: left as Node<'float'>,
      bubbles: bubbles as Node<'float'>,
      present: present as Node<'float'>,
      resolved: resolved as Node<'float'>,
      total: total as Node<'float'>,
    }
  }

  /**
   * The crests breaking now, from the Jacobian of the choppy displacement against its spread here, and the spume a
   * strong gale tears off them, whitening the steep faces around them too.
   */
  protected breakingFoam(sums: CascadeSums): Node<'float'> {
    const { nodes } = this
    const stretched = sums.stretch
    const sheared = sums.shear
    const lambda = nodes.choppiness
    const jacobian = float(1)
      .sub(stretched.x.mul(lambda))
      .mul(float(1).sub(stretched.y.mul(lambda)))
      .sub(sheared.mul(sheared).mul(lambda.mul(lambda)))
    // The Jacobian's spread here (first order): λ σ, σ² the slope variance drawn. Foam below 1 + λ z σ, softly.
    const spread = sqrt(max(sums.resolved, 0)).mul(lambda)
    const threshold = float(1).add(spread.mul(nodes.whitecapScore))
    const edge = spread.mul(0.25).add(1e-4)
    const breaking = float(1).sub(smoothstep(threshold.sub(edge), threshold.add(edge), jacobian))
    const spumeThreshold = float(1).add(spread.mul(nodes.whitecapScore.add(WAVE_SPUME_REACH)))
    const spume = float(1)
      .sub(smoothstep(threshold, spumeThreshold.add(edge), jacobian))
      .mul(nodes.spume)
      .mul(WAVE_SPUME_OPACITY)

    return max(breaking, spume) as unknown as Node<'float'>
  }

  /**
   * A cascade read at the mip level of `mipFootprint` (metres; level 0 on the CPU path, whose texture has no mips), inside
   * a branch: its surface and foam texels, and the slope variance its slopes draw there, `fade` and `depthWeight` applied
   * as to its slopes: its whole less what the filtered slopes leave inside the pixel (`filteredSlopeVarianceNode`),
   * which the roughness takes. The foam texture's moments are 0 on the CPU path: the variance drawn is then the faded whole.
   */
  protected sampleFilteredCascade(
    index: number,
    plane: Node<'vec2'>,
    mipFootprint: Node<'float'>,
    shaping: CascadeShaping,
  ): { surface: Node<'vec4'>; foamAndShear: Node<'vec4'>; drawnMeanSquareSlope: Node<'float'> } {
    const { fade, depthWeight } = shaping
    const filtered = (texelMeters: Node<'float'>) =>
      cascadeMipLevelNode(mipFootprint, texelMeters).mul(this.nodes.slopeFiltering).toVar() as unknown as Node<'float'>
    const { first, second, weights } = this.cascadeCopies(index, plane, (uv, copy) => {
      const level = copy === 0 ? filtered(this.nodes.texelSizes[index]!) : filtered(this.nodes.texelSizes[index]!.mul(WAVE_TILE_VARIATION_SCALE))
      // The foam, the shear ∂Dx/∂y and the slopes' mean square share a texture: two reads a copy, not three.
      const surface = this.nodes.surfaceSampler.sample(uv).depth(int(index)).level(level) as unknown as Node<'vec4'>
      const foam = this.nodes.foamSampler.sample(uv).depth(int(index)).level(level) as unknown as Node<'vec4'>

      return { surface, foam, level }
    })
    const firstWeight = weights.x
    const secondWeight = weights.y
    const aa = firstWeight.mul(firstWeight)
    const bb = secondWeight.mul(secondWeight)
    // The share of the cascade's slope variance the mix keeps (1 with the first copy alone, 1 / scale² with the second).
    const kept = aa.add(bb)
    // Slopes and their derivatives mix as the weights, mean squares as their squares; the foam's and the bubbles'
    // densities as the copies' shares of the area, which those squares give once summed to 1 (`tileVariation.ts`).
    const surface = first.surface.mul(firstWeight).add(second.surface.mul(secondWeight)) as unknown as Node<'vec4'>
    const firstShare = aa.div(kept)
    const secondShare = bb.div(kept)
    const foamAndShear = vec4(
      first.foam.x.mul(firstShare).add(second.foam.x.mul(secondShare)),
      first.foam.y.mul(firstWeight).add(second.foam.y.mul(secondWeight)),
      first.foam.z.mul(firstShare).add(second.foam.z.mul(secondShare)),
      first.foam.w.mul(aa).add(second.foam.w.mul(bb)),
    ) as unknown as Node<'vec4'>
    const hiddenOf = (copy: { surface: Node<'vec4'>; foam: Node<'vec4'>; level: Node<'float'> }) =>
      filteredSlopeVarianceNode(copy.foam.w as unknown as Node<'float'>, copy.surface.xy as unknown as Node<'vec2'>, copy.level)
    const hidden = hiddenOf(first).mul(aa).add(hiddenOf(second).mul(bb))
    const hiddenShaped = depthWeight === undefined ? hidden : hidden.mul(depthWeight.mul(depthWeight))
    // What the mix leaves out of the cascade's slopes is not drawn either: the roughness takes it, as what filtering hides.
    const drawn = this.nodes.meanSquareSlopes[index]!.mul(kept).sub(hiddenShaped).mul(fade.mul(fade))

    return { surface, foamAndShear, drawnMeanSquareSlope: drawn as unknown as Node<'float'> }
  }

  /**
   * The waves past the near branch of `sampleWaves`, on the GPU path, packed as `computeWaves` packs them: the largest
   * cascade alone, filtered, as the others have long given all their slopes to the roughness, fading out between levels
   * `WAVE_FILTERED_FADE_LEVELS` of its mip chain by `footprint` (as `sampleWaves` stops by it), where it nearly has
   * too. Two reads; the foam is the whitecap share spread evenly, as beyond the waves.
   */
  protected computeFarWaves(plane: Node<'vec2'>, footprint: Node<'float'>, mipFootprint: Node<'float'>, depthMeters?: Node<'float'>): Node<'vec4'> {
    const texelMeters = this.nodes.texelSizes[0]!
    const fade = float(1)
      .sub(smoothstep(texelMeters.mul(2 ** WAVE_FILTERED_FADE_LEVELS[0]), texelMeters.mul(2 ** WAVE_FILTERED_FADE_LEVELS[1]), footprint))
      .mul(this.nodes.farWeight) as unknown as Node<'float'>
    const depthWeight =
      depthMeters === undefined
        ? undefined
        : (min(cascadeDepthWeightNode(this.nodes.cascadeDepthSpectra[0] as unknown as Node<'vec4'>, depthMeters), 1) as unknown as Node<'float'>)
    const { surface, drawnMeanSquareSlope } = this.sampleFilteredCascade(0, plane, mipFootprint, { fade, depthWeight })

    return vec4(surface.xy.mul(this.weighted(fade, depthWeight)), drawnMeanSquareSlope, this.nodes.whitecapCoverage) as unknown as Node<'vec4'>
  }

  /**
   * The ripples finer than the smallest cascade, near the camera: its texture read again shrunk by each of
   * `WAVE_DETAIL_SCALES` and turned, scaled so that together they carry the slope variance the cascades leave out. Each
   * fades as a cascade does, by its own texels; the variance drawn comes back with them, for the roughness to give up.
   */
  protected sampleDetail(plane: Node<'vec2'>, footprint: Node<'float'>): { slope: Node<'vec2'>; meanSquareSlope: Node<'float'> } {
    const last = this.nodes.cascades().length - 1
    const lengthMeters = this.nodes.cascades()[last]!.lengthMeters
    const share = this.nodes.unresolvedMeanSquareSlope.div(WAVE_DETAIL_SCALES.length)
    const gain = sqrt(share.div(max(this.nodes.meanSquareSlopes[last]!, 1e-8)))
    let slope: Node = vec2(0)
    let drawn: Node = float(0)

    WAVE_DETAIL_SCALES.forEach((scale, index) => {
      const angle = WAVE_DETAIL_ANGLES_RADIANS[index]!
      const cosine = Math.cos(angle)
      const sine = Math.sin(angle)
      const turned = vec2(plane.x.mul(cosine).sub(plane.y.mul(sine)), plane.x.mul(sine).add(plane.y.mul(cosine)))
      const texelMeters = this.nodes.texelSizes[last]!.div(scale)
      const fade = float(1)
        .sub(smoothstep(texelMeters.mul(0.75), texelMeters.mul(2), footprint))
        .mul(this.nodes.weight)
      const sampled = this.nodes.surfaceSampler
        .sample(turned.mul(scale / lengthMeters))
        .depth(int(last))
        .level(float(0)).xy
      // The slope found in the turned frame, turned back.
      const back = vec2(sampled.x.mul(cosine).add(sampled.y.mul(sine)), sampled.y.mul(cosine).sub(sampled.x.mul(sine)))

      slope = (slope as Node<'vec2'>).add(back.mul(gain.mul(fade)))
      drawn = (drawn as Node<'float'>).add(share.mul(fade.mul(fade)))
    })

    return { slope: slope as Node<'vec2'>, meanSquareSlope: drawn as Node<'float'> }
  }

  /**
   * How much each cascade's waves are scaled in water `depthMeters` deep, against deep water, before they break
   * (`cascadeDepthWeight`): the long waves feel the bottom where it is shallower than about half their wavelength, the
   * short chop runs on. Exactly 1 in deep water (`WAVE_UNKNOWN_DEPTH_METERS` where nothing gives the depth). Its
   * swell's shoaling makes it more than 1 in the shallows: cap the sea's height by its breaking (`depthShapedHeightRatio`).
   */
  depthWeights(depthMeters: Node<'float'>): Node<'float'>[] {
    return this.nodes.cascadeDepthSpectra.map(spectrum => cascadeDepthWeightNode(spectrum as unknown as Node<'vec4'>, depthMeters))
  }

  /** The share of the sea's significant wave height left by the cascades' `depthWeights`: `√(Σ wᵢ² vᵢ)`, vᵢ their shares of its variance. */
  depthShapedHeightRatio(weights: readonly Node<'float'>[]): Node<'float'> {
    let variance: Node = float(0)

    weights.forEach((weight, index) => {
      variance = (variance as Node<'float'>).add(weight.mul(weight).mul(this.nodes.cascadeDepthSpectra[index]!.w))
    })

    return sqrt(variance as Node<'float'>) as unknown as Node<'float'>
  }

  /**
   * The surface's displacement at a point of the plane, in a vertex shader: east and north (the choppy waves' pull
   * towards the crests, -λ D) and up (the height), metres. Each cascade fades where `spacingMeters` (the vertices'
   * spacing) covers several of its texels, so a coarse mesh does not alias the short waves, and scales by its
   * `depthWeights` when given. Zero on the CPU path, which transforms neither.
   */
  sampleDisplacement(plane: Node<'vec2'>, spacingMeters: Node<'float'>, depthWeights?: readonly Node<'float'>[]): Node<'vec3'> {
    let displacement: Node = vec3(0)

    const cascadeCount = this.nodes.cascades().length

    for (let index = 0; index < cascadeCount; index++) {
      const fade = this.weighted(this.cascadeFade(index, spacingMeters), depthWeights?.[index])
      // The second copy is the same sea scaled up: its displacements scale with it (`tileVariation.ts`).
      const { first, second, weights } = this.cascadeCopies(index, plane, uv => this.nodes.foldSampler.sample(uv).depth(int(index)).level(float(0)))
      const fold = first.mul(weights.x).add(second.mul(weights.y.mul(WAVE_TILE_VARIATION_SCALE)))

      displacement = (displacement as Node<'vec3'>).add(
        vec3(fold.z.mul(this.nodes.choppiness.negate()), fold.w.mul(this.nodes.choppiness.negate()), fold.y).mul(fade),
      )
    }

    return (displacement as Node<'vec3'>).mul(this.nodes.foamFromWaves) as unknown as Node<'vec3'>
  }

  /**
   * The surface's slopes (east, north) at a point of the plane, outside a fragment shader: each cascade fades where
   * `spacingMeters` covers several of its texels, and scales by its `depthWeights` when given, as in `sampleDisplacement`.
   */
  sampleSlope(plane: Node<'vec2'>, spacingMeters: Node<'float'>, depthWeights?: readonly Node<'float'>[]): Node<'vec2'> {
    let slope: Node = vec2(0)

    const cascadeCount = this.nodes.cascades().length

    for (let index = 0; index < cascadeCount; index++) {
      const fade = this.weighted(this.cascadeFade(index, spacingMeters), depthWeights?.[index])

      slope = (slope as Node<'vec2'>).add(this.sampleCascadeSlope(index, plane).mul(fade))
    }

    return slope as Node<'vec2'>
  }

  /**
   * How the waves curve over a point of the seafloor: the Laplacian of their height (per metre), what focuses sunlight into
   * caustics, read back where the surface sent the light that lands at `plane` (`displacementPerSlopeMeters` × the slope
   * along it), from the shortest cascades' slopes differenced over `baselineMeters`. Callable inside a branch. See
   * docs/spike/SPIKE.md, "WaveSurface: sampling the waves".
   */
  sampleCurvature(plane: Node<'vec2'>, baselineMeters: Node<'float'>, displacementPerSlopeMeters: Node<'float'>): Node<'float'> {
    const cascades = this.nodes.cascades()
    const curvatureOf = (index: number): Node<'float'> => {
      const lengthMeters = cascades[index]!.lengthMeters
      const step = max(baselineMeters, this.nodes.texelSizes[index]!)
      const sample = (point: Node<'vec2'>): Node<'vec2'> => this.sampleCascadeSlope(index, point)
      const landing = sample(plane)
      const source = plane.sub(landing.xy.mul(displacementPerSlopeMeters.mul(this.nodes.weight))) as unknown as Node<'vec2'>
      const here = sample(source)
      const east = sample(source.add(vec2(step, 0)) as unknown as Node<'vec2'>)
      const north = sample(source.add(vec2(0, step)) as unknown as Node<'vec2'>)
      const laplacian = east.x.sub(here.x).add(north.y.sub(here.y)).div(step)
      const fade = float(1).sub(smoothstep(lengthMeters / 16, lengthMeters / 4, step))

      return laplacian.mul(fade) as unknown as Node<'float'>
    }
    const last = cascades.length - 1

    return Fn(() => {
      const curvature = float(curvatureOf(last)).toVar()

      if (last > 0) {
        If(this.nodes.detailWeight.greaterThan(0.5).and(baselineMeters.lessThan(cascades[last - 1]!.lengthMeters / 4)), () => {
          curvature.addAssign(curvatureOf(last - 1))
        })
      }

      return curvature.mul(this.nodes.weight)
    })() as unknown as Node<'float'>
  }

  /**
   * Bands of foam along the wind, 0 to about 2 (mean 1): the foam texture's noise stretched downwind by `streakStretch`,
   * so lingering foam lies in streaks once the wind blows them out. 1 (no streaks) at a stretch of 1, and farther than a
   * pixel per streak.
   */
  protected foamStreaks(plane: Node<'vec2'>, footprint: Node<'float'>, gradients: PlaneGradients): Node<'float'> {
    const downwind = this.nodes.downwind as unknown as Node<'vec2'>
    const across = vec2(downwind.y, downwind.x.negate())
    // Into the streaks' frame (across, along), a tile spanning two streaks (the green channel has two features a tile).
    const toStreaks = (offset: Node<'vec2'>) => vec2(offset.dot(across), offset.dot(downwind).div(this.nodes.streakStretch)).div(FOAM_STREAK_WIDTH_METERS * 2)
    const bands = this.nodes.foamPatternSampler.sample(toStreaks(plane)).grad(toStreaks(gradients.x), toStreaks(gradients.y)).y.mul(2).sub(1)
    const strength = smoothstep(1, 3, this.nodes.streakStretch).mul(
      float(1).sub(smoothstep(FOAM_STREAK_WIDTH_METERS * 0.25, FOAM_STREAK_WIDTH_METERS, footprint)),
    )

    return float(1).add(bands.mul(2.2).mul(strength)).max(0) as unknown as Node<'float'>
  }

  /**
   * Foam of `density` (0 to 1) broken into bubbly cells, from the foam texture: fresh foam covers them all, thinning foam
   * opens their middles into a web, then wisps. Farther than a pixel per cell, the density itself.
   */
  protected foamPattern(plane: Node<'vec2'>, footprint: Node<'float'>, density: Node<'float'>, gradients: PlaneGradients): Node<'float'> {
    const pattern = this.nodes.foamPatternSampler
      .sample(plane.div(FOAM_TILE_METERS))
      .grad(gradients.x.div(FOAM_TILE_METERS), gradients.y.div(FOAM_TILE_METERS)).x
    const patches = smoothstep(pattern.sub(0.1), pattern.add(0.1), density)

    return mix(patches, density, smoothstep(FOAM_CELL_METERS * 0.5, FOAM_CELL_METERS * 2, footprint)) as unknown as Node<'float'>
  }

  /**
   * Cascade `index` read at a point of the plane as its two copies (`tileVariation.ts`), by `read` at each copy's
   * texture coordinates (`copy` 1 for the second, whose texels are `WAVE_TILE_VARIATION_SCALE` times larger), and the
   * weights (a, b) that mix them, a² + b² scale² = 1. The smallest cascade is read once, as both, weighted (1, 0).
   */
  protected cascadeCopies<Sample>(
    index: number,
    plane: Node<'vec2'>,
    read: (uv: Node<'vec2'>, copy: 0 | 1) => Sample,
  ): { first: Sample; second: Sample; weights: Node<'vec2'> } {
    const lengthMeters = this.nodes.cascades()[index]!.lengthMeters
    const tile = plane.div(lengthMeters) as unknown as Node<'vec2'>

    // The smallest cascade alone, read once (`tileVariation.ts`): weights (1, 0), its read standing for both copies.
    if (index === this.nodes.cascades().length - 1) {
      const only = read(tile, 0)

      return { first: only, second: only, weights: vec2(1, 0) as unknown as Node<'vec2'> }
    }

    const secondTile = plane.div(lengthMeters * WAVE_TILE_VARIATION_SCALE).add(vec2(...WAVE_TILE_VARIATION_OFFSET)) as unknown as Node<'vec2'>

    return { first: read(tile, 0), second: read(secondTile, 1), weights: tileVariationWeightsNode(index, tile) }
  }

  /** Cascade `index`'s slopes (east, north) at a point of the plane, its two copies mixed, at level 0. */
  protected sampleCascadeSlope(index: number, plane: Node<'vec2'>): Node<'vec2'> {
    const { first, second, weights } = this.cascadeCopies(index, plane, uv => this.nodes.surfaceSampler.sample(uv).depth(int(index)).level(float(0)).xy)

    return first.mul(weights.x).add(second.mul(weights.y)) as unknown as Node<'vec2'>
  }

  /** A cascade's fade times its depth weight, when there is one. */
  protected weighted(fade: Node<'float'>, depthWeight: Node<'float'> | undefined): Node<'float'> {
    return depthWeight === undefined ? fade : (fade.mul(depthWeight) as unknown as Node<'float'>)
  }

  /**
   * 1 while a cascade's texels are well sampled at `footprint` metres, falling to 0 before it spans two of them: for
   * what reads level 0 alone (the vertices, the CPU path), where a cascade sampled sparser than that shimmers.
   */
  protected cascadeFade(index: number, footprint: Node<'float'>): Node<'float'> {
    const texelMeters = this.nodes.texelSizes[index]!

    return float(1)
      .sub(smoothstep(texelMeters.mul(0.75), texelMeters.mul(2), footprint))
      .mul(this.nodes.weight) as unknown as Node<'float'>
  }
}
