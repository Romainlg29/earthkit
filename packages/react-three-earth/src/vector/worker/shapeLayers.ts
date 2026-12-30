import { classifyRings } from '@maplibre/maplibre-gl-style-spec'

import { strokeReach } from './lineGeometry.js'

import { colorWithOpacity, lineGeometryOptions, patternName, shapeTranslatePixels } from './layerProperties.js'
import type { AcceptedFeature, StyleState } from './styleState.js'
import type { FlatRings } from './flatRings.js'
import type { Point, ShapeBuilder } from './ShapeBuilder.js'
import type { CompiledStyleLayer, Rgba, StyleEvaluation, StyleFeature } from './styleLayers.js'
import type { VectorTileFeatureLike } from './tileProviders.js'
import { lineGradientAlong, planePatternMapping, type TilePlacement } from './tileGeometry.js'
import { TILE_EXTENT, type FeatureState, type PatternRectangle } from './types.js'

/** Line gradients are evaluated at this many points from start to end (MapLibre's ramp texture width). */
const LINE_GRADIENT_SAMPLES = 256
/** Kept beyond a stroke's reach, in map pixels: multisampling colours a region's pixel from just outside its tile. */
const CLIP_GUARD_PIXELS = 2

/** Pattern lookups of one tile: the images it asked for, and those that do not exist. */
export interface TileImages {
  used: Set<string>
  missing: Set<string>
}

/** What one tile's processing learns about feature-state, for its bucket. */
interface FeatureStateUse {
  colorKeys: Set<string>
  rebuildKeys: Set<string>
}

/** The draped shapes of one tile being built, and what its features are evaluated at. */
export interface ShapeTile {
  shapes: ShapeBuilder
  zoom: number
  unitsPerPixel: number
  placement: TilePlacement
  images: TileImages
  uses: FeatureStateUse
}

/** A polygon with more rings than this keeps its largest ones. */
export const MAXIMUM_POLYGON_RINGS = 500

/** A layer as a tile reads it: `factor` takes its source layer's coordinates to tile units. */
interface LayerRead {
  layer: CompiledStyleLayer
  factor: number
}

/** A fill's outline is a pixel wide, mitred at most to twice its half: the same for every feature. */
const fillReach = (layer: CompiledStyleLayer, unitsPerPixel: number): number =>
  layer.type === 'fill' && layer.has('paint', 'fill-outline-color') ? unitsPerPixel : 0

/** One feature of a shape layer, about to be drawn. */
interface FeatureDraw {
  tile: ShapeTile
  layer: CompiledStyleLayer
  accepted: AcceptedFeature
  evaluation: StyleEvaluation
}

interface ShapeDraw extends FeatureDraw {
  /** The feature's geometry, moved by the layer's translate. */
  geometry: Point[][]
}

/** A line's widths in map pixels and its opacity at a feature-state, hairline fade included. */
interface LineStroke {
  widthPixels: number
  gapPixels: number
  blurWidth: number
  lineOpacity: (at: StyleEvaluation) => number
}

/** Marks the feature for a rebuild when the layer bakes its feature-state: a state change then processes the tile again. */
const markBaked = (draw: ShapeDraw): void => {
  const { key } = draw.accepted

  if (key !== undefined && draw.layer.featureStateDependence !== 'none') draw.tile.uses.rebuildKeys.add(key)
}

/**
 * Tessellates the features of `fill`, `line` and `circle` layers (and `fill-extrusion` drawn flat) into a tile's
 * draped shapes, keeping per-layer caches (gradient ramps, translates) and the warnings said once.
 */
export class ShapeLayers {
  protected readonly style: StyleState
  /** Gradient ramps of line layers, by zoom (layers are replaced, never mutated, when the style changes). */
  protected readonly lineGradients = new WeakMap<CompiledStyleLayer, Map<number, Rgba[]>>()
  /** Line layers with a `line-gradient` on a source without line metrics, warned about once. */
  protected readonly warnedLineGradients = new Set<string>()
  protected readonly warnedTranslateAnchors = new Set<string>()
  /** Each shape layer's translate at the zoom last asked (layers are replaced, never mutated, when the style changes). */
  protected readonly translateByLayer = new WeakMap<CompiledStyleLayer, { zoom: number; pixels: [number, number] }>()

  constructor(style: StyleState) {
    this.style = style
  }

  /** Adds a feature a shape layer accepted to the tile's shapes. */
  add(tile: ShapeTile, layer: CompiledStyleLayer, accepted: AcceptedFeature, geometry: Point[][]): void {
    const { zoom, unitsPerPixel } = tile
    const evaluation: StyleEvaluation = { zoom, feature: accepted.feature, featureState: accepted.state }

    tile.shapes.setGroup(layer.group)
    const draw: ShapeDraw = { tile, layer, accepted, evaluation, geometry: this.translateGeometry(layer, geometry, zoom, unitsPerPixel) }

    if (layer.type === 'fill' || layer.type === 'fill-extrusion') this.addFill(draw)
    else if (layer.type === 'line') this.addLine(draw)
    else if (layer.type === 'circle') this.addCircle(draw)
  }

  /**
   * Whether nothing of a feature can show, as the shaders drop what lies outside the tile: its box, moved by the
   * layer's translate and widened by its stroke, misses the tile. Fills are asked with `accepted` null, lines with it,
   * for their own width; every other layer is kept.
   */
  isOutsideTile(tile: ShapeTile, read: LayerRead, source: VectorTileFeatureLike, accepted: AcceptedFeature | null): boolean {
    const { layer, factor } = read
    const isAsked = accepted === null ? layer.type === 'fill' || layer.type === 'fill-extrusion' : layer.type === 'line'

    if (!isAsked || layer.custom !== null) return false

    const box = source.bbox()
    const west = box[0]! * factor
    const north = box[1]! * factor
    const east = box[2]! * factor
    const south = box[3]! * factor

    // A box on the tile is kept without evaluating anything: most are
    if (east >= 0 && south >= 0 && west <= TILE_EXTENT && north <= TILE_EXTENT) return false

    const { zoom, unitsPerPixel } = tile
    const [rightPixels, downPixels] = this.shapeTranslate(layer, zoom)
    const right = rightPixels * unitsPerPixel
    const down = downPixels * unitsPerPixel
    const reach =
      accepted === null
        ? fillReach(layer, unitsPerPixel)
        : this.lineReach(layer, { zoom, feature: accepted.feature, featureState: accepted.state }, unitsPerPixel)
    const margin = reach + CLIP_GUARD_PIXELS * unitsPerPixel

    return east + right < -margin || south + down < -margin || west + right > TILE_EXTENT + margin || north + down > TILE_EXTENT + margin
  }

  /** How far a line's band goes from its geometry, in tile units. */
  protected lineReach(layer: CompiledStyleLayer, evaluation: StyleEvaluation, unitsPerPixel: number): number {
    const { offset, cap, join, miterLimit } = lineGeometryOptions(layer, evaluation, unitsPerPixel)

    return strokeReach({
      width: Math.max(layer.evaluate<number>('paint', 'line-width', evaluation), 1) * unitsPerPixel,
      gapWidth: layer.evaluate<number>('paint', 'line-gap-width', evaluation) * unitsPerPixel,
      offset,
      cap,
      join,
      miterLimit,
    })
  }

  /**
   * Sets the colour of the vertices about to be added; false when there is nothing to draw. A feature whose colour
   * depends on its state gets a slot, and is drawn even while transparent (a hover highlight, for example).
   */
  protected claimColor(draw: FeatureDraw, role: string, evaluate: (state: FeatureState) => Rgba): boolean {
    const { tile, layer } = draw
    const { key, state } = draw.accepted
    const color = evaluate(state)

    if (key !== undefined && layer.featureStateDependence === 'colors') {
      const slot = this.style.colorTable.allocate(key, `${key}\u0000${layer.id}\u0000${role}\u0000${tile.zoom}`, evaluate, state)

      tile.shapes.setColor(color)
      if (slot !== 0) {
        tile.shapes.setColorSlot(slot)
        tile.uses.colorKeys.add(key)

        return true
      }

      tile.uses.rebuildKeys.add(key) // the slot table is full: baked, so a state change processes the tile again
    }

    if (color[3] === 0) return false

    tile.shapes.setColor(color)

    return true
  }

  protected addFill(draw: ShapeDraw): void {
    const { tile, layer, evaluation, geometry } = draw
    const { unitsPerPixel, shapes } = tile

    if (draw.accepted.feature.type !== 3) return

    const prefix = layer.type
    const polygons = classifyRings(geometry as never, MAXIMUM_POLYGON_RINGS) as unknown as Point[][][]
    const pattern = patternName(layer, `${prefix}-pattern`, evaluation)

    if (pattern !== null) {
      this.addPatternFill(draw, pattern, at => layer.evaluate<number>('paint', `${prefix}-opacity`, at), polygons)

      return
    }

    if (this.claimFillColor(draw)) shapes.addPolygons(polygons)

    if (this.claimOutlineColor(draw)) for (const ring of geometry) shapes.addLine(ring, { width: unitsPerPixel, join: 'miter' })
  }

  /** Whether `addFlatFill` draws this layer: a fill without a pattern, where the data puts it. */
  drawsFlatFill(layer: CompiledStyleLayer, zoom: number): boolean {
    if (layer.type !== 'fill' || layer.has('paint', 'fill-pattern')) return false

    const [rightPixels, downPixels] = this.shapeTranslate(layer, zoom)

    return rightPixels === 0 && downPixels === 0
  }

  /** `add` for a feature that gives its rings as flat numbers, in a layer `drawsFlatFill` accepts. */
  addFlatFill(tile: ShapeTile, layer: CompiledStyleLayer, accepted: AcceptedFeature, rings: FlatRings): void {
    tile.shapes.setGroup(layer.group)
    if (accepted.feature.type !== 3) return

    const draw: FeatureDraw = { tile, layer, accepted, evaluation: { zoom: tile.zoom, feature: accepted.feature, featureState: accepted.state } }

    if (this.claimFillColor(draw)) tile.shapes.addFlatPolygons(rings)

    if (this.claimOutlineColor(draw)) tile.shapes.addFlatLines(rings, { width: tile.unitsPerPixel, join: 'miter' })
  }

  protected claimFillColor(draw: FeatureDraw): boolean {
    const { layer, tile } = draw
    const { feature } = draw.accepted
    const prefix = layer.type
    const opacity = (at: StyleEvaluation) => layer.evaluate<number>('paint', `${prefix}-opacity`, at)

    return this.claimColor(draw, 'fill', featureState => colorWithOpacity(layer, `${prefix}-color`, { zoom: tile.zoom, feature, featureState }, opacity))
  }

  /** False without an outline to draw, too. */
  protected claimOutlineColor(draw: FeatureDraw): boolean {
    const { layer, tile, evaluation } = draw
    const { feature } = draw.accepted

    if (layer.type !== 'fill' || !layer.has('paint', 'fill-outline-color') || !layer.evaluate<boolean>('paint', 'fill-antialias', evaluation)) return false

    const opacity = (at: StyleEvaluation) => layer.evaluate<number>('paint', 'fill-opacity', at)

    return this.claimColor(draw, 'outline', featureState => colorWithOpacity(layer, 'fill-outline-color', { zoom: tile.zoom, feature, featureState }, opacity))
  }

  /**
   * A patterned fill has no outline and no colour (MapLibre); a missing image draws nothing. Its opacity is baked,
   * so a state-dependent opacity processes the tile again.
   */
  protected addPatternFill(draw: ShapeDraw, pattern: string, opacity: (at: StyleEvaluation) => number, polygons: Point[][][]): void {
    const { tile, layer } = draw
    const { shapes, unitsPerPixel } = tile

    markBaked(draw)
    const rectangle = this.lookUpPattern(pattern, tile.images)
    const patternOpacity = opacity(draw.evaluation)

    if (rectangle === null || patternOpacity <= 0) return

    shapes.setColor([255, 255, 255, Math.round(patternOpacity * 255)])
    // The image moves with a translated fill, as in MapLibre: map it from where the shape was before the move.
    const mapping = planePatternMapping(rectangle, tile.placement, unitsPerPixel)
    const [rightPixels, downPixels] = this.shapeTranslate(layer, tile.zoom)

    mapping.originX -= rightPixels * unitsPerPixel * mapping.imagePixelsPerUnit
    mapping.originY -= downPixels * unitsPerPixel * mapping.imagePixelsPerUnit
    shapes.setPattern(rectangle, mapping)
    shapes.addPolygons(polygons)
    shapes.setPattern(null)
  }

  protected addLine(draw: ShapeDraw): void {
    const { tile, layer, evaluation } = draw
    const { feature } = draw.accepted
    const { zoom, unitsPerPixel } = tile

    if (feature.type !== 2 && feature.type !== 3) return

    let widthPixels = layer.evaluate<number>('paint', 'line-width', evaluation)
    const gapPixels = layer.evaluate<number>('paint', 'line-gap-width', evaluation)
    // Hairlines: draw one pixel wide and fade, as MapLibre's antialiasing does.
    const fade = widthPixels > 0 && widthPixels < 1 ? widthPixels : 1

    widthPixels = Math.max(widthPixels, widthPixels > 0 ? 1 : 0)
    if (widthPixels <= 0) return

    const lineOpacity = (at: StyleEvaluation) => layer.evaluate<number>('paint', 'line-opacity', at) * fade
    const pattern = patternName(layer, 'line-pattern', evaluation)
    const rectangle = pattern === null ? null : this.lookUpPattern(pattern, tile.images)

    if (pattern !== null && rectangle === null) return // missing image: nothing, as in MapLibre

    // A gradient replaces the colour (and dashes), and needs the line metrics of a GeoJSON source with `lineMetrics`
    const ramp = rectangle === null && layer.has('paint', 'line-gradient') ? this.lineGradientRamp(layer, zoom, feature) : null
    const blurWidth = Math.max(0, layer.evaluate<number>('paint', 'line-blur', evaluation)) * unitsPerPixel
    const stroke: LineStroke = { widthPixels, gapPixels, blurWidth, lineOpacity }

    if (ramp !== null) this.addGradientLine(draw, stroke, ramp)
    else if (this.claimLineColor(draw, rectangle, lineOpacity)) this.addPlainLine(draw, stroke, rectangle)
  }

  /** A line whose colour follows its `line-gradient`; baked, so a state-dependent opacity processes the tile again. */
  protected addGradientLine(draw: ShapeDraw, stroke: LineStroke, ramp: readonly Rgba[]): void {
    const { tile, layer, evaluation, geometry } = draw
    const { properties } = draw.accepted.feature
    const { unitsPerPixel, shapes } = tile

    markBaked(draw)
    const opacity = stroke.lineOpacity(evaluation)

    if (opacity <= 0) return

    const start = Number(properties['mapbox_clip_start'])
    const end = Number(properties['mapbox_clip_end'])

    shapes.setColor([0, 0, 0, 0])
    const { offset, cap, join, miterLimit } = lineGeometryOptions(layer, evaluation, unitsPerPixel)

    for (const line of geometry) {
      shapes.addLine(line, {
        width: stroke.widthPixels * unitsPerPixel,
        gapWidth: stroke.gapPixels * unitsPerPixel,
        offset,
        cap,
        join,
        miterLimit,
        blurWidth: stroke.blurWidth,
        gradient: lineGradientAlong(line, { start, end, ramp, opacity }),
      })
    }
  }

  /** Sets a line's colour, or a pattern's opacity; false when the line draws nothing. */
  protected claimLineColor(draw: ShapeDraw, rectangle: PatternRectangle | null, lineOpacity: (at: StyleEvaluation) => number): boolean {
    const { tile, layer, evaluation } = draw
    const { feature } = draw.accepted

    if (rectangle === null) {
      return this.claimColor(draw, 'line', featureState => colorWithOpacity(layer, 'line-color', { zoom: tile.zoom, feature, featureState }, lineOpacity))
    }

    // Patterned lines bake their opacity: a state-dependent opacity processes the tile again.
    markBaked(draw)
    const alpha = Math.round(lineOpacity(evaluation) * 255)

    if (alpha === 0) return false

    tile.shapes.setColor([255, 255, 255, alpha])

    return true
  }

  /** A line of one colour or pattern, dashed when the layer says so. */
  protected addPlainLine(draw: ShapeDraw, stroke: LineStroke, rectangle: PatternRectangle | null): void {
    const { tile, layer, evaluation, geometry } = draw
    const { unitsPerPixel, shapes } = tile
    const width = stroke.widthPixels * unitsPerPixel
    // Dashes do not combine with a pattern (MapLibre).
    const dashes =
      rectangle === null && layer.has('paint', 'line-dasharray')
        ? layer.evaluate<number[] | { values: number[] }>('paint', 'line-dasharray', evaluation)
        : undefined
    const dashLengths = dashes === undefined ? undefined : (Array.isArray(dashes) ? dashes : dashes.values).map(length => length * width)

    shapes.setPattern(rectangle)
    const { offset, cap, join, miterLimit } = lineGeometryOptions(layer, evaluation, unitsPerPixel)

    for (const line of geometry) {
      shapes.addLine(line, {
        width,
        gapWidth: stroke.gapPixels * unitsPerPixel,
        offset,
        cap,
        join,
        miterLimit,
        blurWidth: stroke.blurWidth,
        ...(dashLengths !== undefined ? { dashes: dashLengths } : {}),
      })
    }

    shapes.setPattern(null)
  }

  protected addCircle(draw: ShapeDraw): void {
    const { tile, layer, evaluation, geometry } = draw
    const { feature } = draw.accepted
    const { zoom, unitsPerPixel, shapes } = tile

    if (feature.type !== 1) return

    const radius = layer.evaluate<number>('paint', 'circle-radius', evaluation) * unitsPerPixel
    const strokeWidth = layer.evaluate<number>('paint', 'circle-stroke-width', evaluation) * unitsPerPixel
    const fill = (featureState: FeatureState) => {
      const at: StyleEvaluation = { zoom, feature, featureState }

      return layer.evaluateColor('circle-color', at, layer.evaluate<number>('paint', 'circle-opacity', at))
    }
    const stroke = (featureState: FeatureState) => {
      const at: StyleEvaluation = { zoom, feature, featureState }

      return layer.evaluateColor('circle-stroke-color', at, layer.evaluate<number>('paint', 'circle-stroke-opacity', at))
    }
    // MapLibre's `circle-blur` is a share of the outer radius (stroke included): the circle fades over that distance
    // from its outer rim, and the fill over the same distance at its own rim, onto the stroke.
    const blur = Math.max(0, layer.evaluate<number>('paint', 'circle-blur', evaluation))
    const outerRadius = radius + strokeWidth
    const fillBlur = radius > 0 ? (blur * outerRadius) / radius : 0

    for (const ring of geometry) {
      for (const point of ring) {
        if (strokeWidth > 0 && this.claimColor(draw, 'stroke', stroke)) shapes.addCircle(point, outerRadius, blur)

        if (this.claimColor(draw, 'circle', fill)) shapes.addCircle(point, radius, fillBlur)
      }
    }
  }

  /** The pattern's place in the atlas, recording the lookup for the tile's image lists. */
  protected lookUpPattern(name: string, images: TileImages): PatternRectangle | null {
    images.used.add(name)
    const rectangle = this.style.images.getPattern(name)

    if (rectangle === null && this.style.images.isMissing(name)) images.missing.add(name)

    return rectangle
  }

  /**
   * The geometry moved by the layer's `fill-translate`, `line-translate` or `circle-translate` (pixels right and down),
   * or the same array without one. Draped layers turn with the map, so a `viewport` anchor is drawn as `map`, with a
   * warning once per layer.
   */
  protected translateGeometry(layer: CompiledStyleLayer, geometry: Point[][], zoom: number, unitsPerPixel: number): Point[][] {
    const [rightPixels, downPixels] = this.shapeTranslate(layer, zoom)

    if (rightPixels === 0 && downPixels === 0) return geometry

    const right = rightPixels * unitsPerPixel
    const down = downPixels * unitsPerPixel

    return geometry.map(ring => ring.map(point => ({ x: point.x + right, y: point.y + down })))
  }

  /**
   * `shapeTranslatePixels`, evaluated once per layer and zoom (not data-driven, so the same for every feature), with the
   * `viewport` anchor warning.
   */
  protected shapeTranslate(layer: CompiledStyleLayer, zoom: number): [number, number] {
    const cached = this.translateByLayer.get(layer)

    if (cached?.zoom === zoom) return cached.pixels

    const pixels = shapeTranslatePixels(layer, zoom)

    this.translateByLayer.set(layer, { zoom, pixels })
    if (pixels[0] === 0 && pixels[1] === 0) return pixels

    const property = `${layer.type}-translate`

    if (layer.evaluate<string>('paint', `${property}-anchor`, { zoom }) === 'viewport' && !this.warnedTranslateAnchors.has(layer.id)) {
      this.warnedTranslateAnchors.add(layer.id)
      console.warn(
        `MapStyleSource: layer "${layer.id}" has ${property}-anchor "viewport", which draped layers cannot follow; it is drawn as "map". Use "map" to silence this.`,
      )
    }

    return pixels
  }

  /**
   * The layer's `line-gradient` sampled from progress 0 to 1, or null when the feature carries no line metrics (the
   * line is then drawn with `line-color`, as a warning says once per layer).
   */
  protected lineGradientRamp(layer: CompiledStyleLayer, zoom: number, feature: StyleFeature): Rgba[] | null {
    if (typeof feature.properties['mapbox_clip_start'] !== 'number' || typeof feature.properties['mapbox_clip_end'] !== 'number') {
      if (!this.warnedLineGradients.has(layer.id)) {
        this.warnedLineGradients.add(layer.id)
        console.warn(
          `MapStyleSource: layer "${layer.id}" has a line-gradient, which needs a geojson source with \`lineMetrics: true\`; it is drawn with line-color.`,
        )
      }

      return null
    }

    let byZoom = this.lineGradients.get(layer)

    if (byZoom === undefined) this.lineGradients.set(layer, (byZoom = new Map<number, Rgba[]>()))

    let ramp = byZoom.get(zoom)

    if (ramp === undefined) {
      ramp = Array.from({ length: LINE_GRADIENT_SAMPLES }, (_entry, index) => layer.evaluateLineGradient(zoom, index / (LINE_GRADIENT_SAMPLES - 1)))
      byZoom.set(zoom, ramp)
    }

    return ramp
  }
}
