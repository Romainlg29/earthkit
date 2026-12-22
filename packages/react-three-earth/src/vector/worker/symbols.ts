import { Growable } from './Growable.js'
import { GLYPH_BUFFER, type AtlasGlyph } from './glyphs.js'
import { layoutPointLabel, type Box, type LineLabelPath, type ShapedText } from './labels.js'
import type { Point } from './ShapeBuilder.js'
import type { Rgba } from './styleLayers.js'
import type { SymbolMesh } from './types.js'

/** `SymbolMesh.flags` bits. */
export const SYMBOL_ALLOW_OVERLAP = 1
export const SYMBOL_IGNORE_PLACEMENT = 2
/** Laid along a line on the screen (`symbol-placement: line`), glyph by glyph. */
export const SYMBOL_LINE = 4
/** A line label turned around where its line runs right to left on the screen (`text-keep-upright`). */
export const SYMBOL_KEEP_UPRIGHT = 8
/** Has an icon (`icon-image`): its box is in `SymbolMesh.iconBoxes`, and variable anchors move only the text. */
export const SYMBOL_ICON = 16
/** An icon without text: `SymbolMesh.boxes` holds the icon's box. */
export const SYMBOL_ICON_ONLY = 32
/** `symbol-height-anchor: absolute`: its height is measured from sea level, whatever the ground under it. */
export const SYMBOL_ABSOLUTE_HEIGHT = 64
/** `SymbolMesh.glyphIndices` of an icon's vertices: a colour image, or an SDF image tinted with `icon-color`. */
export const ICON_GLYPH_INDEX = -2
export const SDF_ICON_GLYPH_INDEX = -3

/** A label's icon, laid out by the worker once per tile. */
export interface ScreenLabelIcon {
  /** The icon's place in the style's image atlas, in atlas pixels. */
  rectangle: { x: number; y: number; width: number; height: number }
  /** 24 × `icon-size` at the tile's zoom and one deeper: the main thread scales the icon by it at the camera's zoom. */
  sizePixels: number
  nextZoomSizePixels: number
  /** Its corners around the label's anchor (top-left, top-right, bottom-right, bottom-left), in image pixels at icon-size 1. */
  corners: Point[]
  /** Bounds of the corners. */
  box: Box
  sdf: boolean
  color: Rgba
  haloColor: Rgba
  haloWidthPixels: number
}

/** One label facing the viewer, as the worker lays it out once per tile. */
export interface ScreenLabel {
  /** Anchor in tile units (0 to `TILE_EXTENT`, y down). */
  anchor: Point
  /** The text, or null for an icon alone. */
  shaped: ShapedText | null
  icon?: ScreenLabelIcon
  /** `text-offset`, in pixels of a 24 px font. */
  offset: Point
  rotationRadians: number
  /** `text-size` at the tile's zoom and one zoom deeper, in pixels: the main thread interpolates at the camera's zoom. */
  sizePixels: number
  nextZoomSizePixels: number
  paddingPixels: number
  /** `symbol-height-offset` at the tile's zoom and one zoom deeper, in metres. Default: 0, on the ground. */
  heightOffsetMeters?: number
  nextZoomHeightOffsetMeters?: number
  /** `symbol-height-anchor: absolute`: the offset is measured from sea level rather than the ground. Default: false. */
  absoluteHeight?: boolean
  allowOverlap: boolean
  ignorePlacement: boolean
  /** The style layer's position among the style's layers: higher draws and places first. */
  layerIndex: number
  sortKey: number
  color: Rgba
  haloColor: Rgba
  haloWidthPixels: number
  /** Same text in the same layer: the main thread matches labels across tiles and zooms with it (fades, duplicates). */
  key: string
  /** The feature it labels: its source layer and index there (feature queries resolve hits with it). */
  sourceLayer: string
  featureIndex: number
  /**
   * `text-variable-anchor`: the label box's shift for each anchor in order, (x, y) in pixels of a 24 px font from
   * the box centred on the anchor point (the glyphs are laid out centred). Placement tries them in turn.
   */
  anchorShifts?: number[]
  /** Line placement: the stretch of line the glyphs follow, and the sharpest turn between glyphs (`text-max-angle`). */
  line?: LineLabelPath & { maximumAngleRadians: number; keepUpright: boolean }
}

/** The colours of a quad: a label's text or its icon. */
type QuadPaint = Pick<ScreenLabelIcon, 'color' | 'haloColor' | 'haloWidthPixels'>

/** Where a quad goes: its label, its glyph (−1 for none, or an icon kind), and its rectangle in pixels of its atlas. */
interface QuadPlacement {
  labelIndex: number
  glyphIndex: number
  left: number
  top: number
  right: number
  bottom: number
}

/** Points a quad at a rectangle of its atlas, with `border` pixels around it (a glyph's SDF buffer). */
const setQuadRectangle = (quad: QuadPlacement, { x, y, width, height }: { x: number; y: number; width: number; height: number }, border: number): void => {
  quad.left = x
  quad.top = y
  quad.right = x + width + border * 2
  quad.bottom = y + height + border * 2
}

/**
 * Accumulates the labels of one tile that face the viewer. Glyph corners are in pixels of a 24 px font around the
 * label's anchor (y down, as on the screen), so the main thread scales them by the size it interpolates for the
 * camera's zoom and moves them to the anchor's screen position each frame.
 */
export class SymbolBuilder {
  protected readonly anchors: number[] = []
  protected readonly sizes: number[] = []
  protected readonly boxes: number[] = []
  protected readonly paddings: number[] = []
  protected readonly heightOffsets: number[] = []
  protected readonly flags: number[] = []
  protected readonly layerIndices: number[] = []
  protected readonly sortKeys: number[] = []
  protected readonly keys: string[] = []
  protected readonly sourceLayers: string[] = []
  protected readonly featureIndices: number[] = []
  protected readonly lineStarts: number[] = []
  protected readonly lineLengths: number[] = []
  protected readonly lineAnchors: number[] = []
  protected readonly maximumAngles: number[] = []
  protected readonly linePoints = new Growable(size => new Float32Array(size))
  protected readonly glyphStarts: number[] = []
  protected readonly glyphCounts: number[] = []
  protected readonly glyphOffsets = new Growable(size => new Float32Array(size))
  protected readonly glyphHalfWidths = new Growable(size => new Float32Array(size))
  protected readonly glyphIndices = new Growable(size => new Float32Array(size))
  protected readonly anchorShiftStarts: number[] = []
  protected readonly anchorShiftCounts: number[] = []
  protected readonly anchorShifts: number[] = []
  protected readonly iconBoxes: number[] = []
  protected readonly iconSizes: number[] = []
  protected readonly corners = new Growable(size => new Float32Array(size))
  protected readonly uvs = new Growable(size => new Float32Array(size))
  protected readonly labelIndices = new Growable(size => new Float32Array(size))
  protected readonly colors = new Growable(size => new Uint8Array(size))
  protected readonly haloColors = new Growable(size => new Uint8Array(size))
  protected readonly haloWidths = new Growable(size => new Float32Array(size))
  protected readonly indices = new Growable(size => new Uint32Array(size))
  /** Scratch: the box of the line label being added. */
  protected readonly lineLabelBox: Box = { minimumX: 0, minimumY: 0, maximumX: 0, maximumY: 0 }
  /** Reused for each quad added, passed to `addQuad`. */
  protected readonly quad: QuadPlacement = { labelIndex: 0, glyphIndex: 0, left: 0, top: 0, right: 0, bottom: 0 }

  get labelCount(): number {
    return this.keys.length
  }

  add(label: ScreenLabel): void {
    if (label.line !== undefined) {
      this.addLineLabel(label, label.line)

      return
    }

    const { quads, boxes } =
      label.shaped === null ? { quads: [], boxes: [] } : layoutPointLabel(label.shaped, { offset: label.offset, rotationRadians: label.rotationRadians })
    const icon = label.icon
    const textBox = quads.length === 0 ? undefined : boxes[0]

    if (textBox === undefined && icon === undefined) return

    const labelIndex = this.keys.length
    // The text's box; an icon alone puts its own here.
    const box = textBox ?? icon!.box
    const flags =
      (label.allowOverlap ? SYMBOL_ALLOW_OVERLAP : 0) |
      (label.ignorePlacement ? SYMBOL_IGNORE_PLACEMENT : 0) |
      (label.absoluteHeight === true ? SYMBOL_ABSOLUTE_HEIGHT : 0) |
      (icon === undefined ? 0 : SYMBOL_ICON) |
      (textBox === undefined ? SYMBOL_ICON_ONLY : 0)

    this.addLabelData(label, box, flags, icon)
    this.lineStarts.push(0)
    this.lineLengths.push(0)
    this.lineAnchors.push(0)
    this.maximumAngles.push(0)
    this.glyphStarts.push(0)
    this.glyphCounts.push(0)
    // The icon first: drawn under its text.
    const quad = this.quad

    quad.labelIndex = labelIndex
    if (icon !== undefined) {
      quad.glyphIndex = icon.sdf ? SDF_ICON_GLYPH_INDEX : ICON_GLYPH_INDEX
      setQuadRectangle(quad, icon.rectangle, 0)
      this.addQuad(quad, icon.corners, icon)
    }

    quad.glyphIndex = -1
    for (const { corners, glyph } of quads) this.addGlyphQuad(quad, glyph, corners, label)
  }

  /**
   * A label along a line: each glyph's corners around its own advance centre on the baseline, and its distance
   * from the label's middle along the line, in pixels of a 24 px font. The main thread walks the projected line.
   */
  protected addLineLabel(label: ScreenLabel, line: NonNullable<ScreenLabel['line']>): void {
    const shaped = label.shaped

    if (shaped === null || shaped.glyphs.length === 0) return

    const middle = (shaped.left + shaped.right) / 2
    const box = this.lineLabelBox
    const quad = this.quad

    box.minimumX = shaped.left - middle
    box.minimumY = shaped.top
    box.maximumX = shaped.right - middle
    box.maximumY = shaped.bottom
    this.addLabelData(
      label,
      box,
      SYMBOL_LINE |
        (line.keepUpright ? SYMBOL_KEEP_UPRIGHT : 0) |
        (label.allowOverlap ? SYMBOL_ALLOW_OVERLAP : 0) |
        (label.ignorePlacement ? SYMBOL_IGNORE_PLACEMENT : 0),
    )
    this.lineStarts.push(this.linePoints.length / 2)
    this.lineLengths.push(line.points.length)
    this.lineAnchors.push(line.anchorIndex)
    this.maximumAngles.push(line.maximumAngleRadians)
    for (const { x, y } of line.points) this.linePoints.push2(x, y)

    this.glyphStarts.push(this.glyphOffsets.length)
    this.glyphCounts.push(shaped.glyphs.length)
    quad.labelIndex = this.keys.length - 1
    for (const { glyph, x, y, scale, centerX } of shaped.glyphs) {
      quad.glyphIndex = this.glyphOffsets.length
      const width = (glyph.width + GLYPH_BUFFER * 2) * scale
      const height = (glyph.height + GLYPH_BUFFER * 2) * scale

      this.glyphOffsets.push1(centerX - middle)
      // The advance, not the bitmap with its SDF buffer, so neighbouring labels pack as tightly as the text.
      this.glyphHalfWidths.push1(Math.max((glyph.advance * scale) / 2, 1))
      const left = x - centerX

      const corners = [
        { x: left, y },
        { x: left + width, y },
        { x: left + width, y: y + height },
        { x: left, y: y + height },
      ]

      this.addGlyphQuad(quad, glyph, corners, label)
    }
  }

  protected addIconData(icon?: ScreenLabelIcon): void {
    this.iconBoxes.push(icon?.box.minimumX ?? 0, icon?.box.minimumY ?? 0, icon?.box.maximumX ?? 0, icon?.box.maximumY ?? 0)
    this.iconSizes.push(icon?.sizePixels ?? 0, icon?.nextZoomSizePixels ?? 0)
  }

  protected addLabelData(label: ScreenLabel, box: Box, flags: number, icon?: ScreenLabelIcon): void {
    this.addIconData(icon)
    this.anchors.push(label.anchor.x, label.anchor.y)
    this.sizes.push(label.sizePixels, label.nextZoomSizePixels)
    this.boxes.push(box.minimumX, box.minimumY, box.maximumX, box.maximumY)
    this.paddings.push(label.paddingPixels)
    this.heightOffsets.push(label.heightOffsetMeters ?? 0, label.nextZoomHeightOffsetMeters ?? label.heightOffsetMeters ?? 0)
    this.flags.push(flags)
    this.layerIndices.push(label.layerIndex)
    this.sortKeys.push(label.sortKey)
    this.keys.push(label.key)
    this.sourceLayers.push(label.sourceLayer)
    this.featureIndices.push(label.featureIndex)
    const shifts = label.anchorShifts ?? []

    this.anchorShiftStarts.push(this.anchorShifts.length / 2)
    this.anchorShiftCounts.push(shifts.length / 2)
    for (const shift of shifts) this.anchorShifts.push(shift)
  }

  /** A glyph's quad for `quad`'s label and glyph slot, over the glyph's bitmap with its SDF buffer. */
  protected addGlyphQuad(quad: QuadPlacement, glyph: AtlasGlyph, corners: readonly Point[], paint: QuadPaint): void {
    setQuadRectangle(quad, glyph, GLYPH_BUFFER)
    this.addQuad(quad, corners, paint)
  }

  /** One quad: corners in the label's units, at `quad`'s label, glyph slot and atlas rectangle. */
  protected addQuad(quad: QuadPlacement, corners: readonly Point[], paint: QuadPaint): void {
    const firstVertex = this.labelIndices.length
    const { labelIndex, glyphIndex, left, top, right, bottom } = quad
    const [red, green, blue, alpha] = paint.color
    const [haloRed, haloGreen, haloBlue, haloAlpha] = paint.haloColor
    const haloWidthPixels = paint.haloWidthPixels
    const firstCorner = corners[0]!
    const secondCorner = corners[1]!
    const thirdCorner = corners[2]!
    const fourthCorner = corners[3]!

    this.corners.push4(firstCorner.x, firstCorner.y, secondCorner.x, secondCorner.y)
    this.corners.push4(thirdCorner.x, thirdCorner.y, fourthCorner.x, fourthCorner.y)
    this.uvs.push4(left, top, right, top)
    this.uvs.push4(right, bottom, left, bottom)
    for (let corner = 0; corner < 4; corner++) {
      this.labelIndices.push1(labelIndex)
      this.glyphIndices.push1(glyphIndex)
      this.colors.push4(red, green, blue, alpha)
      this.haloColors.push4(haloRed, haloGreen, haloBlue, haloAlpha)
      this.haloWidths.push1(haloWidthPixels)
    }

    this.indices.push3(firstVertex, firstVertex + 1, firstVertex + 2)
    this.indices.push3(firstVertex, firstVertex + 2, firstVertex + 3)
  }

  build(): SymbolMesh | null {
    if (this.keys.length === 0) return null

    const vertexCount = this.labelIndices.length

    return {
      anchors: new Float32Array(this.anchors),
      sizes: new Float32Array(this.sizes),
      boxes: new Float32Array(this.boxes),
      paddings: new Float32Array(this.paddings),
      heightOffsets: new Float32Array(this.heightOffsets),
      flags: new Uint8Array(this.flags),
      layerIndices: new Uint16Array(this.layerIndices),
      sortKeys: new Float32Array(this.sortKeys),
      keys: this.keys,
      sourceLayers: this.sourceLayers,
      featureIndices: new Uint32Array(this.featureIndices),
      lineStarts: new Uint32Array(this.lineStarts),
      lineLengths: new Uint16Array(this.lineLengths),
      lineAnchors: new Uint16Array(this.lineAnchors),
      maximumAngles: new Float32Array(this.maximumAngles),
      linePoints: this.linePoints.toArray(),
      glyphStarts: new Uint32Array(this.glyphStarts),
      glyphCounts: new Uint16Array(this.glyphCounts),
      glyphOffsets: this.glyphOffsets.toArray(),
      glyphHalfWidths: this.glyphHalfWidths.toArray(),
      anchorShiftStarts: new Uint32Array(this.anchorShiftStarts),
      anchorShiftCounts: new Uint8Array(this.anchorShiftCounts),
      anchorShifts: new Float32Array(this.anchorShifts),
      iconBoxes: new Float32Array(this.iconBoxes),
      iconSizes: new Float32Array(this.iconSizes),
      glyphIndices: this.glyphIndices.toArray(),
      corners: this.corners.toArray(),
      uvs: this.uvs.toArray(),
      labelIndices: this.labelIndices.toArray(),
      colors: this.colors.toArray(),
      haloColors: this.haloColors.toArray(),
      haloWidths: this.haloWidths.toArray(),
      indices: vertexCount <= 65_535 ? new Uint16Array(this.indices.array.subarray(0, this.indices.length)) : this.indices.toArray(),
    }
  }
}

/** Every typed array of a symbol mesh. */
const symbolMeshArrays = (mesh: SymbolMesh) => [
  mesh.anchors,
  mesh.sizes,
  mesh.boxes,
  mesh.paddings,
  mesh.heightOffsets,
  mesh.flags,
  mesh.layerIndices,
  mesh.sortKeys,
  mesh.featureIndices,
  mesh.lineStarts,
  mesh.lineLengths,
  mesh.lineAnchors,
  mesh.maximumAngles,
  mesh.linePoints,
  mesh.glyphStarts,
  mesh.glyphCounts,
  mesh.glyphOffsets,
  mesh.glyphHalfWidths,
  mesh.anchorShiftStarts,
  mesh.anchorShiftCounts,
  mesh.anchorShifts,
  mesh.iconBoxes,
  mesh.iconSizes,
  mesh.glyphIndices,
  mesh.corners,
  mesh.uvs,
  mesh.labelIndices,
  mesh.colors,
  mesh.haloColors,
  mesh.haloWidths,
  mesh.indices,
]

/** Bytes a symbol mesh holds, for cache budgets. */
export const symbolMeshByteLength = (mesh: SymbolMesh | null): number => {
  if (mesh === null) return 0

  const arrays = symbolMeshArrays(mesh)

  return arrays.reduce((sum, array) => sum + array.byteLength, 0) + [...mesh.keys, ...mesh.sourceLayers].reduce((sum, key) => sum + key.length * 2, 0)
}

/** Typed arrays of a symbol mesh, to transfer. */
export const symbolMeshBuffers = (mesh: SymbolMesh | null): ArrayBufferLike[] => {
  if (mesh === null) return []

  return symbolMeshArrays(mesh).map(array => array.buffer)
}
