import type { Atmosphere } from '@earthkit/globe'
import { compileInBackground } from '@earthkit/globe/rendering'
import { FloatType, NearestFilter, NoColorSpace, RenderTarget, Vector3 } from 'three'
import { exp, float, Fn, If, max, min, saturate, screenCoordinate, select, uniform, vec3, vec4 } from 'three/tsl'
import { NodeMaterial, QuadMesh, RendererUtils, type Node, type WebGPURenderer } from 'three/webgpu'

import type { CloudMarch } from './cloudMarch.js'
import type { LitVolumeColumn, VolumeLights, VolumeSample } from './cloudMarchTypes.js'
import { VOLUME_CLOUD_OCTAVES, VOLUME_SMALLEST_COVERAGE } from './cloudNodes.js'
import type { CloudShading } from './cloudShading.js'
import { cloudNoiseTextures } from './noise.js'

/** The size of the detail read at the point, kilometres: every octave of the clouds' noise shows. */
const PROBE_FOOTPRINT_KILOMETERS = 0.005
/** The farthest a point under the clouds looks for them towards the sun, kilometres: a low sun shines in from the side. */
const LONGEST_WAY_TO_BASE_KILOMETERS = 50
/** Written in the reading's last channel: a frame whose shader still compiled leaves the target without it. */
const WRITTEN = 2
/** How dense a cloud's lumps are, of 1, where its light has faded in from 0 at its outline. */
const LIT_LUMPS = 0.1
const ISOTROPIC_PHASE = 1 / (4 * Math.PI)

/** The cloud around a point, as a `CloudProbe` last read it. */
export interface CloudProbeReading {
  /** How thick the cloud is there, per metre: light from `d` metres away comes through as `exp(-extinctionPerMeter * d)`. 0 in clear air. */
  extinctionPerMeter: number
  /**
   * The share of the sun's beam that reaches the point through the clouds, 0 to 1: 1 above and away from them. It counts for a
   * point under them too, and in a gap between two, where the clouds farther off dim it by their mean.
   */
  sunTransmittance: number
  /**
   * The light the cloud there glows with all round, but for the sun's beam: linear RGB radiance in the atmosphere's
   * units (`Atmosphere.getSunAndSkyIlluminance`). It fades to 0 at a cloud's edge and is 0 outside: light an effect with the brighter of it
   * and the skylight there over π.
   */
  readonly radiance: Vector3
}

/** What a probe reads of its clouds. @internal */
export interface CloudProbeSource {
  readonly shading: CloudShading
  readonly march: CloudMarch
  /** Draws a frame: a reading changed. */
  readonly requestFrame: () => void
}

/** The GPU side of a probe, built for one atmosphere. */
interface ProbePass {
  readonly atmosphere: Atmosphere | null
  readonly material: NodeMaterial
  readonly quad: QuadMesh
  readonly target: RenderTarget
  ready: boolean
}

/**
 * Reads the volumetric clouds at one point that moves, on the CPU: how thick the cloud is there, how much sun gets
 * through to it and the light around it. For what flies through the clouds (vapor, smoke, a cabin's light, turbulence).
 * It reads the clouds that are drawn, on the GPU, each frame drawn; the reading comes back a frame or
 * two later. Make one with `clouds.createProbe()`, set its `position`, and `dispose` it.
 *
 * @example
 * import { Clouds } from '@earthkit/clouds'
 * import type { Object3D } from 'three'
 *
 * declare const clouds: Clouds
 * declare const aircraft: Object3D
 *
 * const probe = clouds.createProbe()
 *
 * const update = () => {
 *   probe.position.setFromMatrixPosition(aircraft.matrixWorld)
 *   const isInCloud = probe.reading.extinctionPerMeter > 0.001
 *   console.log(isInCloud, probe.reading.sunTransmittance)
 * }
 */
export class CloudProbe {
  /** Where to read, in the globe's world axes (Earth-centred, metres). Set it before the frame; at the origin nothing is read. */
  readonly position = new Vector3()
  /** The last reading, updated in place: clear air until the first one, and while the clouds draw no volume. */
  readonly reading: CloudProbeReading = { extinctionPerMeter: 0, sunTransmittance: 1, radiance: new Vector3() }
  protected readonly source: CloudProbeSource
  protected readonly onDispose: (probe: CloudProbe) => void
  protected readonly positionKilometers = uniform(new Vector3())
  protected pass: ProbePass | null = null
  protected rendererState = {} as ReturnType<typeof RendererUtils.saveRendererState>
  protected pending = false
  /** Something changed while a reading was in flight: it is still to be read. */
  protected changedSince = false
  /** What the reading in flight was taken from. */
  protected readonly readPosition = new Vector3()
  protected readonly readSunDirection = new Vector3()
  protected readRevision = 0
  protected readVersion = 0
  /** Bumped when a reading in flight must be dropped. */
  protected version = 0
  protected hasReading = false
  protected disposed = false

  /** @internal */
  constructor(source: CloudProbeSource, onDispose: (probe: CloudProbe) => void) {
    this.source = source
    this.onDispose = onDispose
  }

  /** Whether `reading` holds the clouds at the point rather than the clear air it starts with. */
  get isReady(): boolean {
    return this.hasReading
  }

  /**
   * Reads the clouds at `position` once the reading before has landed; `isDrawn` false (no volume to read) clears it.
   * `revision` counts the clouds' own changes (`CloudRevision`). `Clouds` calls it each frame.
   *
   * @internal
   * @hot
   */
  update(renderer: WebGPURenderer, atmosphere: Atmosphere | null, revision: number, isDrawn: boolean): void {
    if (this.disposed) return

    if (!isDrawn || this.position.lengthSq() === 0) {
      if (this.hasReading || this.pending) this.clear()

      return
    }

    // Until then three's `render` throws.
    if (!renderer.initialized) return

    if (this.pending) {
      this.changedSince ||= this.hasChanged(atmosphere, revision)

      return
    }

    if (this.pass === null || this.pass.atmosphere !== atmosphere) {
      this.release()
      this.pass = this.createPass(atmosphere)
    }

    const { pass } = this

    this.positionKilometers.value.copy(this.position).divideScalar(1000)
    RendererUtils.resetRendererState(renderer, this.rendererState)
    renderer.setRenderTarget(pass.target)
    pass.quad.render(renderer)
    RendererUtils.restoreRendererState(renderer, this.rendererState)
    if (!pass.ready) return

    this.readPosition.copy(this.position)
    this.readSunDirection.copy(this.source.shading.sunDirection.value)
    this.readRevision = revision
    this.readVersion = this.version
    void this.readBack(renderer, pass.target)
  }

  /**
   * Whether a reading taken now could differ from the one in flight. Asking for a frame whenever one was skipped would never
   * end: a frame starts the clouds' settling frames, whose last may be skipped again.
   *
   * @hot
   */
  protected hasChanged(atmosphere: Atmosphere | null, revision: number): boolean {
    return (
      this.readVersion !== this.version ||
      this.readRevision !== revision ||
      this.pass?.atmosphere !== atmosphere ||
      !this.readPosition.equals(this.position) ||
      !this.readSunDirection.equals(this.source.shading.sunDirection.value)
    )
  }

  /** Frees the GPU resources; the next `update` makes them again. @internal */
  release(): void {
    const { pass } = this

    this.version++
    this.pass = null
    if (pass === null) return

    pass.material.dispose()
    pass.target.dispose()
  }

  /** Back to clear air: the clouds were uninstalled or draw no volume. @internal */
  clear(): void {
    this.version++
    this.hasReading = false
    this.reading.extinctionPerMeter = 0
    this.reading.sunTransmittance = 1
    this.reading.radiance.set(0, 0, 0)
  }

  /** Stops reading and frees the GPU resources. */
  dispose(): void {
    if (this.disposed) return

    this.disposed = true
    this.release()
    this.onDispose(this)
  }

  protected async readBack(renderer: WebGPURenderer, target: RenderTarget): Promise<void> {
    const { version } = this

    this.pending = true
    try {
      const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, 2, 1)) as Float32Array

      if (version === this.version) this.land(pixels)
    } catch {
      // A lost device or a disposed target: the next frame tries again.
    } finally {
      this.pending = false
      this.readChanges()
    }
  }

  /** Asks for the frame that reads what changed while a reading was in flight: a host that renders on demand may draw no other. */
  protected readChanges(): void {
    if (this.changedSince && !this.disposed) this.source.requestFrame()

    this.changedSince = false
  }

  /** Takes a reading in, and asks for a frame when it changed, so a host that renders on demand shows it. */
  protected land(pixels: Float32Array): void {
    if (pixels[7] !== WRITTEN) return

    const { reading } = this
    const { radiance } = reading
    const changed =
      !this.hasReading ||
      reading.extinctionPerMeter !== pixels[0] ||
      reading.sunTransmittance !== pixels[1] ||
      radiance.x !== pixels[4] ||
      radiance.y !== pixels[5] ||
      radiance.z !== pixels[6]

    this.hasReading = true
    reading.extinctionPerMeter = pixels[0]!
    reading.sunTransmittance = pixels[1]!
    radiance.set(pixels[4]!, pixels[5]!, pixels[6]!)
    if (changed) this.source.requestFrame()
  }

  protected createPass(atmosphere: Atmosphere | null): ProbePass {
    const target = new RenderTarget(2, 1, { type: FloatType, depthBuffer: false })

    target.texture.minFilter = NearestFilter
    target.texture.magFilter = NearestFilter
    target.texture.colorSpace = NoColorSpace
    const material = new NodeMaterial()

    material.name = 'CloudProbe'
    material.depthTest = false
    material.depthWrite = false
    material.fragmentNode = cloudAtPoint(this.source, this.positionKilometers, atmosphere)
    const quad = new QuadMesh(material)
    const pass: ProbePass = { atmosphere, material, quad, target, ready: false }

    quad.name = 'Clouds [ probe ]'
    compileInBackground(material, {
      onReady: () => {
        pass.ready = true
        this.source.requestFrame()
      },
    })

    return pass
  }
}

/**
 * The probes of one cloud layer.
 *
 * @internal
 */
export class CloudProbes {
  protected readonly source: CloudProbeSource
  protected readonly probes = new Set<CloudProbe>()

  constructor(source: CloudProbeSource) {
    this.source = source
  }

  create(): CloudProbe {
    const probe = new CloudProbe(this.source, disposed => this.probes.delete(disposed))

    this.probes.add(probe)
    this.source.requestFrame()

    return probe
  }

  /** Reads the clouds at every probe, or clear air on the flat map and where no volume is drawn. @hot */
  update(renderer: WebGPURenderer, atmosphere: Atmosphere | null, revision: number, visibility: number): void {
    const { coverage, volumeRangeKilometers } = this.source.shading
    const isDrawn = visibility > 0 && coverage.value > 0 && volumeRangeKilometers.value > 0

    for (const probe of this.probes) probe.update(renderer, atmosphere, revision, isDrawn)
  }

  /** The clouds were uninstalled: the probes read clear air and hold nothing on the GPU until they are back. */
  release(): void {
    for (const probe of this.probes) {
      probe.clear()
      probe.release()
    }
  }
}

/**
 * The clouds at a point, from the field and the light the volume is drawn with: extinction and the sun's transmittance in
 * the first pixel, radiance and `WRITTEN` in the second.
 */
const cloudAtPoint = ({ shading, march }: CloudProbeSource, position: Node<'vec3'>, atmosphere: Atmosphere | null): Node<'vec4'> => {
  const { volumeLighting } = march

  return Fn(() => {
    const textures = cloudNoiseTextures()
    // The light at the layer's middle, where the volume takes it.
    const middle = position.div(position.mul(shading.inverseRadii).length()).toConst()
    const up = middle.mul(shading.inverseSquaredRadii).normalize().toConst()
    const lights = withoutBeam(volumeLighting.volumeLights(atmosphere, middle, up, up))
    const sunRise = up.dot(lights.sunDirection).div(shading.thicknessKilometers).toConst()
    const heightOf = (point: Node<'vec3'>): Node<'float'> => {
      const radius = point.length()

      return radius
        .sub(radius.div(point.mul(shading.inverseBaseRadii).length()))
        .div(shading.thicknessKilometers)
        .toConst() as unknown as Node<'float'>
    }
    const pointHeight = heightOf(position)
    // From under the clouds, the sun comes in where its ray meets their base; at or just below the horizontal, far off.
    const wayToBase = min(max(pointHeight.negate(), 0).div(max(sunRise, 1e-4)), LONGEST_WAY_TO_BASE_KILOMETERS)
    const point = position.add(lights.sunDirection.mul(wayToBase)).toConst()
    const drifted = shading.driftedPoint(point)
    const footprintKilometers = float(PROBE_FOOTPRINT_KILOMETERS) as unknown as Node<'float'>
    const envelope = shading.volumeEnvelope(
      drifted,
      shading.cloudNoiseValue(drifted, footprintKilometers, VOLUME_CLOUD_OCTAVES).value.toConst() as unknown as Node<'float'>,
      shading.localCoverage(point, drifted, footprintKilometers),
      shading.heaping(drifted, footprintKilometers),
    )
    const isUnder = pointHeight.lessThan(0).toConst()
    const height = select(isUnder, 0, pointHeight).toConst()
    const extinction = float(0).toVar()
    const sunTransmittance = float(1).toVar()
    const radiance = vec3(0).toVar()

    If(height.lessThan(envelope.top).and(envelope.coverage.greaterThan(VOLUME_SMALLEST_COVERAGE)), () => {
      const sample = { distance: float(0), height, drifted, footprintKilometers, envelope } as unknown as VolumeSample
      const found = march.columnAt(sample)
      const lumps = shading.cloudAt(textures, found, envelope).toConst() as unknown as Node<'float'>
      const column: LitVolumeColumn = { ...found, creases: float(1) as unknown as Node<'float'>, depth: lumps }

      If(lumps.greaterThan(0).and(isUnder.not()), () => {
        extinction.assign(march.erodedDensity({ textures }, column, lumps).density.mul(column.columnExtinction))
      })
      const sunDrifted = shading.driftedPoint(lights.sunDirection)
      const sunDepth = volumeLighting.sunDepth(
        { textures, lights, jitter: float(0.5) as unknown as Node<'float'>, sunRise: sunRise as unknown as Node<'float'>, sunDrifted },
        column,
        float(1) as unknown as Node<'float'>,
      )
      const inside = volumeLighting.inScatteredLight({ up, lights }, column, float(1) as unknown as Node<'float'>, sunDepth)

      radiance.assign(select(isUnder, vec3(0), inside))
      sunTransmittance.assign(exp(sunDepth.negate()))
      // Up through the top, open sky takes the cloud's place overhead.
      const above = envelope.top.sub(height).mul(shading.thicknessKilometers).mul(column.columnExtinction).mul(envelope.coverage)

      radiance.mulAssign(saturate(float(1).sub(exp(above.negate()))))
      // None in the gaps between the clouds, which their envelope spans.
      radiance.mulAssign(saturate(lumps.div(LIT_LUMPS)))
    })

    return select(screenCoordinate.x.lessThan(1), vec4(extinction.div(1000), sunTransmittance, 0, 0), vec4(radiance, WRITTEN))
  })() as unknown as Node<'vec4'>
}

/** The volume's lights for a point rather than a view: scattered evenly all round, the sun's own beam (the first octave) left out. */
const withoutBeam = (lights: VolumeLights): VolumeLights => {
  const evenly = lights.sunPhases.map(() => float(ISOTROPIC_PHASE) as unknown as Node<'float'>)

  return {
    ...lights,
    sunPhases: evenly.with(0, float(0) as unknown as Node<'float'>),
    moonPhases: evenly,
    // Towards the light, where the volume leaves its dark edges out.
    sunScatteringCosine: float(1) as unknown as Node<'float'>,
    moonScatteringCosine: float(1) as unknown as Node<'float'>,
  }
}
