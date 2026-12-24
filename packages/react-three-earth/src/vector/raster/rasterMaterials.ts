import { DoubleSide, NoBlending, NormalBlending, PlaneGeometry, Texture, Vector2, Vector3, Vector4, type DataTexture, type Object3D } from 'three'
import {
  abs,
  acos,
  atan,
  clamp,
  cos,
  cosh,
  dot,
  float,
  floor,
  Fn,
  If,
  int,
  ivec2,
  length,
  Loop,
  max,
  mix,
  mod,
  pow,
  select,
  sin,
  sqrt,
  sRGBTransferEOTF,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu'

import {
  HILLSHADE_METHODS,
  MAXIMUM_COLOR_RELIEF_STOPS,
  MAXIMUM_HILLSHADE_LIGHTS,
  type ColorReliefPaint,
  type HillshadePaint,
  type RasterPaint,
} from './rasterLayers.js'

/** Earth's equatorial circumference in meters (WGS84), for Web Mercator distances. */
export const EQUATORIAL_CIRCUMFERENCE_METERS = 2 * Math.PI * 6378137

/** Written where an elevation sample has no tile; anything below `NO_DATA_THRESHOLD` counts as missing. */
const NO_DATA_ELEVATION = -1e9
const NO_DATA_THRESHOLD = -1e8

/**
 * The elevation of a region and its slopes, for the hillshade and colour relief layers of one `raster-dem`
 * source: a texture on the source's own pixel grid, so neighbouring regions sample the same values at their shared
 * edge (no seams), with the mapping from region coordinates to it.
 */
export interface ElevationField {
  texture: Texture
  /** Texture coordinates from region coordinates: `u = x × a + b`, `v` (from the top) `= y × c + d`. */
  mapping: Vector4
  /** Texels per side of the texture. */
  size: number
}

/** Per-mesh values the shared materials read (`onObjectUpdate`). */
export interface RasterMeshValues {
  texture?: Texture
  textureSize?: Vector2
  paint?: object
  elevation?: ElevationField
  ramp?: { texture: DataTexture; count: number }
}

const valuesOf = (object: Object3D | null | undefined): RasterMeshValues => {
  return (object?.userData.raster as RasterMeshValues | undefined) ?? {}
}

const emptyTexture = new Texture()

/** A colour in premultiplied sRGB (MapLibre's shader space) to the region pass's linear, straight alpha. */
const toLinearStraight = (premultipliedColor: Node<'vec4'>, alpha: Node<'float'>): Node<'vec4'> => {
  const straight = premultipliedColor.rgb.div(max(premultipliedColor.a, float(1e-6)))

  return vec4(
    sRGBTransferEOTF(clamp(straight, 0, 1) as unknown as Node<'vec3'>) as unknown as Node<'vec3'>,
    premultipliedColor.a.mul(alpha),
  ) as unknown as Node<'vec4'>
}

/** Texture coordinates of the nearest texel's centre, for `*-resampling: nearest`. */
const snapToTexel = (coordinate: Node<'vec2'>, size: Node<'vec2'>): Node<'vec2'> => {
  return floor(coordinate.mul(size)).add(0.5).div(size) as unknown as Node<'vec2'>
}

const createLayerMaterial = (): MeshBasicNodeMaterial => {
  return new MeshBasicNodeMaterial({ transparent: true, blending: NormalBlending, depthTest: false, depthWrite: false, side: DoubleSide })
}

// Not three's `fromArray`: V8 stores arrays from a worker message as generic elements, and once `fromArray` has read one, every
// matrix it reads is converted to generic elements too, so each number written to a matrix is then a heap allocation.

/** @hot */
const setSpin = (target: Vector3, weights: RasterPaint['spinWeights'] | undefined): Vector3 =>
  weights === undefined ? target.set(1, 0, 0) : target.set(weights[0], weights[1], weights[2])

/** @hot */
const setColor = (target: Vector4, color: HillshadePaint['accentColor'] | undefined): Vector4 =>
  color === undefined ? target.set(0, 0, 0, 0) : target.set(color[0], color[1], color[2], color[3])

/**
 * `raster` layers: MapLibre's raster program (hue rotation, saturation, contrast, brightness), in sRGB space as
 * MapLibre computes it, then converted to linear for the region pass.
 */
export const createRasterMaterial = (): MeshBasicNodeMaterial => {
  const paint = (object: Object3D | null | undefined) => valuesOf(object).paint as RasterPaint | undefined
  const image = texture(emptyTexture).onObjectUpdate(({ object }, self) => {
    self.value = valuesOf(object).texture ?? emptyTexture
  })
  const size = uniform(new Vector2(1, 1)).onObjectUpdate(({ object }, self) => self.value.copy(valuesOf(object).textureSize ?? self.value.set(1, 1)))
  const opacity = uniform(1).onObjectUpdate(({ object }) => paint(object)?.opacity ?? 0)
  const spin = uniform(new Vector3(1, 0, 0)).onObjectUpdate(({ object }, self) => setSpin(self.value, paint(object)?.spinWeights))
  const brightnessMinimum = uniform(0).onObjectUpdate(({ object }) => paint(object)?.brightnessMinimum ?? 0)
  const brightnessMaximum = uniform(1).onObjectUpdate(({ object }) => paint(object)?.brightnessMaximum ?? 1)
  const saturation = uniform(0).onObjectUpdate(({ object }) => paint(object)?.saturationFactor ?? 0)
  const contrast = uniform(1).onObjectUpdate(({ object }) => paint(object)?.contrastFactor ?? 1)
  const nearest = uniform(0).onObjectUpdate(({ object }) => (paint(object)?.nearest === true ? 1 : 0))
  const material = createLayerMaterial()

  material.colorNode = Fn(() => {
    // Quad uv has v = 1 at the north edge; decoded tiles have v = 0 at the image top (the imagery compositor's convention).
    const coordinate = uv().flipY() as unknown as Node<'vec2'>
    const color = image.sample(mix(coordinate, snapToTexel(coordinate, size as unknown as Node<'vec2'>), nearest)) as unknown as Node<'vec4'>
    const rgb = color.rgb
    const spun = vec3(dot(rgb, spin.xyz), dot(rgb, spin.zxy), dot(rgb, spin.yzx))
    // MapLibre averages the colour before the rotation.
    const average = color.r.add(color.g).add(color.b).div(3)
    const saturated = spun.add(average.sub(spun).mul(saturation))
    const contrasted = saturated.sub(0.5).mul(contrast).add(0.5)
    const bright = mix(vec3(brightnessMinimum), vec3(brightnessMaximum), contrasted)

    return vec4(sRGBTransferEOTF(clamp(bright, 0, 1) as unknown as Node<'vec3'>) as unknown as Node<'vec3'>, color.a.mul(opacity))
  })()

  return material
}

/** Samples the region's elevation field: slopes east and south (m/m) in xy, elevation in z, coverage in w. */
const sampleElevationField = (object: (object: Object3D | null | undefined) => RasterMeshValues, nearest: Node<'float'>): Node<'vec4'> => {
  const field = texture(emptyTexture).onObjectUpdate(({ object: mesh }, self) => {
    self.value = object(mesh).elevation?.texture ?? emptyTexture
  })

  // Not mergeable: `color-relief` samples it beside its ramp, and both start on the same placeholder texture, which
  // three would merge into one when it builds the shader (see `wrapOverlaysNodeMaterial`).
  field.mergeable = false
  const mapping = uniform(new Vector4()).onObjectUpdate(({ object: mesh }, self) =>
    self.value.copy(object(mesh).elevation?.mapping ?? self.value.set(0, 0, 0, 0)),
  )
  const size = uniform(1).onObjectUpdate(({ object: mesh }) => object(mesh).elevation?.size ?? 1)
  // The region quad's uv is the region coordinate (y up, north).
  const region = uv()
  const coordinate = vec2(region.x.mul(mapping.x).add(mapping.y), region.y.mul(mapping.z).add(mapping.w)) as unknown as Node<'vec2'>
  const texelSize = vec2(size, size) as unknown as Node<'vec2'>

  return field.sample(mix(coordinate, snapToTexel(coordinate, texelSize), nearest)) as unknown as Node<'vec4'>
}

/** `x mod y`, always positive (as GLSL's `mod`, and TSL's on both backends). */
const positiveModulo = (x: Node<'float'>, y: number): Node<'float'> => {
  return mod(x, float(y)) as unknown as Node<'float'>
}

const hillshadePaint = (object: Object3D | null | undefined) => valuesOf(object).paint as HillshadePaint | undefined

const createHillshadeLight = (index: number) => ({
  direction: uniform(0).onObjectUpdate(({ object }) => hillshadePaint(object)?.directionsRadians[index] ?? 0),
  altitude: uniform(0).onObjectUpdate(({ object }) => hillshadePaint(object)?.altitudesRadians[index] ?? 0),
  shadow: uniform(new Vector4()).onObjectUpdate(({ object }, self) => setColor(self.value, hillshadePaint(object)?.shadowColors[index])),
  highlight: uniform(new Vector4()).onObjectUpdate(({ object }, self) => setColor(self.value, hillshadePaint(object)?.highlightColors[index])),
})

type HillshadeLight = ReturnType<typeof createHillshadeLight>

const createHillshadeUniforms = () => {
  const paint = hillshadePaint
  const method = uniform(0).onObjectUpdate(({ object }) => paint(object)?.method ?? 0)
  const exaggeration = uniform(0.5).onObjectUpdate(({ object }) => paint(object)?.exaggeration ?? 0.5)
  const slopeScale = uniform(1).onObjectUpdate(({ object }) => paint(object)?.slopeScale ?? 1)
  const nearest = uniform(0).onObjectUpdate(({ object }) => (paint(object)?.nearest === true ? 1 : 0))
  const accent = uniform(new Vector4()).onObjectUpdate(({ object }, self) => setColor(self.value, paint(object)?.accentColor))
  const lightCount = uniform(1).onObjectUpdate(({ object }) => paint(object)?.directionsRadians.length ?? 1)
  const lights = Array.from({ length: MAXIMUM_HILLSHADE_LIGHTS }, (_light, index) => createHillshadeLight(index))

  return { method, exaggeration, slopeScale, nearest, accent, lightCount, lights }
}

type HillshadeUniforms = ReturnType<typeof createHillshadeUniforms>

const aspectOf = (slope: Node<'vec2'>) =>
  select(slope.x.notEqual(0), atan(slope.y, slope.x.negate()), float(Math.PI / 2).mul(select(slope.y.greaterThan(0), float(1), float(-1))))

/** `hillshade-method: standard`, MapLibre's original algorithm. */
const standardHillshade = (deriv: Node<'vec2'>, uniforms: HillshadeUniforms, first: HillshadeLight) => {
  const PI = Math.PI
  const { exaggeration, accent } = uniforms
  const azimuth = first.direction.add(PI)
  const base = float(1.875).sub(exaggeration.mul(1.75))
  const maximum = 0.5 * PI
  const slope = atan(length(deriv).mul(1.25))
  const scaledSlope = select(
    exaggeration.notEqual(0.5),
    pow(base, slope)
      .sub(1)
      .div(pow(base, float(maximum)).sub(1))
      .mul(maximum),
    slope,
  )
  const intensity = clamp(exaggeration.mul(2), 0, 1)
  const accentColor = float(1).sub(cos(scaledSlope)).mul(accent).mul(intensity)
  const shade = abs(positiveModulo(aspectOf(deriv).add(azimuth).div(PI).add(0.5), 2).sub(1))
  const shadeColor = mix(first.shadow, first.highlight, shade).mul(sin(scaledSlope)).mul(intensity)

  return accentColor.mul(float(1).sub(shadeColor.a)).add(shadeColor)
}

/** The cosine of the angle between the light and the ground's normal, from slopes scaled by the exaggeration (GDAL). */
const incidenceOf =
  (scaled: Node<'vec2'>, normalLength: Node<'float'>) => (cosineAzimuth: Node<'float'>, sineAzimuth: Node<'float'>, altitude: Node<'float'>) =>
    sin(altitude)
      .sub(
        scaled.y
          .mul(cosineAzimuth)
          .mul(cos(altitude))
          .sub(scaled.x.mul(sineAzimuth).mul(cos(altitude))),
      )
      .div(normalLength)

type Incidence = ReturnType<typeof incidenceOf>

const basicLight = (incidence: Incidence, light: HillshadeLight, cosineAzimuth: Node<'float'>, sineAzimuth: Node<'float'>) => {
  const shade = clamp(incidence(cosineAzimuth, sineAzimuth, light.altitude as unknown as Node<'float'>), 0, 1)

  return select(shade.greaterThan(0.5), light.highlight.mul(shade.mul(2).sub(1)), light.shadow.mul(float(1).sub(shade.mul(2))))
}

/** `hillshade-method: multidirectional`: the basic shading of each light, averaged over the lights in use. */
const multidirectionalHillshade = (incidence: Incidence, uniforms: HillshadeUniforms): Node<'vec4'> => {
  let multidirectional: Node<'vec4'> = vec4(0) as unknown as Node<'vec4'>

  for (const [index, light] of uniforms.lights.entries()) {
    const contribution = basicLight(
      incidence,
      light,
      cos(light.direction).negate() as unknown as Node<'float'>,
      sin(light.direction).negate() as unknown as Node<'float'>,
    )

    multidirectional = multidirectional.add(
      select(uniforms.lightCount.greaterThan(index), contribution.div(uniforms.lightCount), vec4(0)),
    ) as unknown as Node<'vec4'>
  }

  return multidirectional
}

/** `hillshade-method: combined`. */
const combinedHillshade = (scaled: Node<'vec2'>, incidence: Incidence, first: HillshadeLight, firstAzimuth: Node<'float'>) => {
  const PI = Math.PI
  const angle = clamp(
    acos(
      clamp(
        incidence(cos(firstAzimuth) as unknown as Node<'float'>, sin(firstAzimuth) as unknown as Node<'float'>, first.altitude as unknown as Node<'float'>),
        -1,
        1,
      ),
    ),
    0,
    PI / 2,
  )
  const steepness = atan(length(scaled)).mul(4 / PI / PI)

  return first.shadow.mul(angle.mul(steepness)).add(
    first.highlight.mul(
      float(PI / 2)
        .sub(angle)
        .mul(steepness),
    ),
  )
}

/** `hillshade-method: igor`. */
const igorHillshade = (scaled: Node<'vec2'>, first: HillshadeLight, firstAzimuth: Node<'float'>) => {
  const PI = Math.PI
  const slopeStrength = atan(length(scaled)).mul(2 / PI)
  const aspectStrength = float(1).sub(abs(positiveModulo(aspectOf(scaled).add(firstAzimuth).div(PI).add(0.5), 2).sub(1)))

  return first.shadow.mul(slopeStrength.mul(aspectStrength)).add(first.highlight.mul(slopeStrength.mul(float(1).sub(aspectStrength))))
}

/**
 * `hillshade` layers: MapLibre 5's hillshade program, every `hillshade-method` (standard, basic, combined, igor,
 * multidirectional), on slopes computed from the region's elevation field.
 */
export const createHillshadeMaterial = (): MeshBasicNodeMaterial => {
  const uniforms = createHillshadeUniforms()
  const { method, slopeScale, nearest, exaggeration, lights } = uniforms
  const material = createLayerMaterial()

  material.colorNode = Fn(() => {
    const field = sampleElevationField(valuesOf, nearest as unknown as Node<'float'>)
    const deriv = field.xy.mul(slopeScale)
    const [first] = lights as [HillshadeLight]
    const standard = standardHillshade(deriv as unknown as Node<'vec2'>, uniforms, first)
    // GDAL's algorithms work on slopes scaled by the exaggeration.
    const scaled = deriv.mul(exaggeration).mul(2)
    const normalLength = sqrt(float(1).add(dot(scaled, scaled)))
    const incidence = incidenceOf(scaled as unknown as Node<'vec2'>, normalLength as unknown as Node<'float'>)
    const firstAzimuth = first.direction.add(Math.PI) as unknown as Node<'float'>
    const basic = basicLight(incidence, first, cos(firstAzimuth) as unknown as Node<'float'>, sin(firstAzimuth) as unknown as Node<'float'>)
    const multidirectional = multidirectionalHillshade(incidence, uniforms)
    const combined = combinedHillshade(scaled as unknown as Node<'vec2'>, incidence, first, firstAzimuth)
    const igor = igorHillshade(scaled as unknown as Node<'vec2'>, first, firstAzimuth)
    const index = (name: (typeof HILLSHADE_METHODS)[number]) => HILLSHADE_METHODS.indexOf(name)
    const color = select(
      method.equal(index('basic')),
      basic,
      select(
        method.equal(index('combined')),
        combined,
        select(method.equal(index('igor')), igor, select(method.equal(index('multidirectional')), multidirectional, standard)),
      ),
    ) as unknown as Node<'vec4'>

    return toLinearStraight(color, field.w as unknown as Node<'float'>)
  })()

  return material
}

/** `color-relief` layers: the colour ramp at the region's elevation, searched as MapLibre does (binary search, then linear). */
export const createColorReliefMaterial = (): MeshBasicNodeMaterial => {
  const paint = (object: Object3D | null | undefined) => valuesOf(object).paint as ColorReliefPaint | undefined
  const opacity = uniform(1).onObjectUpdate(({ object }) => paint(object)?.opacity ?? 0)
  const nearest = uniform(0).onObjectUpdate(({ object }) => (paint(object)?.nearest === true ? 1 : 0))
  const ramp = texture(emptyTexture).onObjectUpdate(({ object }, self) => {
    self.value = valuesOf(object).ramp?.texture ?? emptyTexture
  })

  ramp.mergeable = false
  const count = uniform(1, 'int').onObjectUpdate(({ object }) => valuesOf(object).ramp?.count ?? 1)
  const material = createLayerMaterial()

  material.colorNode = Fn(() => {
    const field = sampleElevationField(valuesOf, nearest as unknown as Node<'float'>)
    const elevation = field.z
    const stopElevation = (stop: Node<'int'>) => ramp.load(ivec2(stop, int(0))).x
    const low = int(0).toVar()
    const high = count.sub(1).toVar()

    // 2^8 = MAXIMUM_COLOR_RELIEF_STOPS: eight halvings find any stop.
    Loop(Math.ceil(Math.log2(MAXIMUM_COLOR_RELIEF_STOPS)), () => {
      If(high.sub(low).greaterThan(1), () => {
        const middle = low.add(high).div(2)

        If(elevation.lessThan(stopElevation(middle as unknown as Node<'int'>)), () => {
          high.assign(middle)
        }).Else(() => {
          low.assign(middle)
        })
      })
    })
    const lowElevation = stopElevation(low as unknown as Node<'int'>)
    const highElevation = stopElevation(high as unknown as Node<'int'>)
    const blend = clamp(elevation.sub(lowElevation).div(max(highElevation.sub(lowElevation), float(1e-6))), 0, 1)
    const color = mix(ramp.load(ivec2(low, int(1))), ramp.load(ivec2(high, int(1))), blend) as unknown as Node<'vec4'>

    return toLinearStraight(color, opacity.mul(field.w) as unknown as Node<'float'>)
  })()

  return material
}

/** Copies a DEM tile's elevations into the region's elevation grid, at the source's own pixels (nearest). */
export const createElevationCopyMaterial = (): MeshBasicNodeMaterial => {
  const elevations = texture(emptyTexture).onObjectUpdate(({ object }, self) => {
    self.value = valuesOf(object).texture ?? emptyTexture
  })
  const size = uniform(new Vector2(1, 1)).onObjectUpdate(({ object }, self) => self.value.copy(valuesOf(object).textureSize ?? self.value.set(1, 1)))
  const material = new MeshBasicNodeMaterial({ blending: NoBlending, depthTest: false, depthWrite: false, side: DoubleSide })

  material.fragmentNode = Fn(() => {
    // Rows from the north: v from the top of the tile.
    const coordinate = uv().flipY()
    const texel = clamp(floor(coordinate.mul(size)), vec2(0), size.sub(1))

    return vec4(elevations.load(ivec2(texel)).x, 0, 0, 1)
  })()

  return material
}

/**
 * Slopes from the elevation grid (MapLibre's `hillshade_prepare`: a Sobel kernel over the 8 neighbours, divided by the
 * ground distance between texels at the texel's latitude), with the elevation and coverage. A missing neighbour takes
 * the centre's elevation, so the edge of the data stays flat instead of a cliff.
 */
export const createSlopeMaterial = () => {
  const elevationGrid = texture(emptyTexture)
  /** Texels per side; normalised Web Mercator t (from the north) of the first row and between rows; meters between rows at the equator. */
  const size = uniform(1)
  const top = uniform(0)
  const step = uniform(0)
  const meters = uniform(1)
  const material = new MeshBasicNodeMaterial({ blending: NoBlending, depthTest: false, depthWrite: false, side: DoubleSide })

  material.fragmentNode = Fn(() => {
    // The texel's centre, counted from the left and from the top; the elevation grid has a one-texel border.
    const texel = vec2(uv().x.mul(size), float(1).sub(uv().y).mul(size))
    const at = (columnOffset: number, rowOffset: number) => elevationGrid.sample(texel.add(vec2(1 + columnOffset, 1 + rowOffset)).div(size)).x
    const center = at(0, 0)
    const sample = (columnOffset: number, rowOffset: number) => {
      const value = at(columnOffset, rowOffset)

      return select(value.lessThan(NO_DATA_THRESHOLD), center, value)
    }
    const northWest = sample(-1, -1)
    const north = sample(0, -1)
    const northEast = sample(1, -1)
    const west = sample(-1, 0)
    const east = sample(1, 0)
    const southWest = sample(-1, 1)
    const south = sample(0, 1)
    const southEast = sample(1, 1)
    // Normalised Web Mercator y from the top of the texel's row: cos(latitude) = 1 / cosh(π (1 − 2 t)).
    const row = texel.y.sub(0.5)
    const fromTop = top.add(row.mul(step))
    const groundStep = meters.div(cosh(float(Math.PI).mul(float(1).sub(fromTop.mul(2)))))
    const eastSlope = northEast
      .add(east.mul(2))
      .add(southEast)
      .sub(northWest.add(west.mul(2)).add(southWest))
      .div(groundStep.mul(8))
    const southSlope = southWest
      .add(south.mul(2))
      .add(southEast)
      .sub(northWest.add(north.mul(2)).add(northEast))
      .div(groundStep.mul(8))
    const covered = select(center.lessThan(NO_DATA_THRESHOLD), float(0), float(1))

    return vec4(eastSlope.mul(covered), southSlope.mul(covered), center.mul(covered), covered)
  })()

  return { material, elevationGrid, size, top, step, meters }
}

/** Fills the elevation grid with "no data" before the tiles are drawn over it. */
export const createNoDataMaterial = (): MeshBasicNodeMaterial => {
  // Data passes write `fragmentNode`: the colour path (lighting, opacity) would clamp negative values.
  const material = new MeshBasicNodeMaterial({ blending: NoBlending, depthTest: false, depthWrite: false, side: DoubleSide })

  material.fragmentNode = vec4(NO_DATA_ELEVATION, 0, 0, 1)

  return material
}

/** A quad spanning [0, 1] × [−1, 0]: a tile placed by its north-west corner. */
export const createTileGeometry = (): PlaneGeometry => {
  const geometry = new PlaneGeometry(1, 1)

  geometry.translate(0.5, -0.5, 0)

  return geometry
}
