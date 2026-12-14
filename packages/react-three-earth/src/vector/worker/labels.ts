import { isArabicScript, needsArabicShaping, shapeArabicCodePoints } from './arabic.js'
import { isClusterCodePoint, needsClusters, substituteClusters } from './clusters.js'
import { hasRightToLeft, mirrorCodePoint, resolveLevels, visualOrder } from './bidi.js'
import { GLYPH_BUFFER, GLYPH_FONT_SIZE, type AtlasGlyph } from './glyphs.js'
import { boundsOf, type Box, type GlyphQuad } from './labelPlacement.js'
import type { GlyphLookup, ShapedGlyph, ShapedText, ShapingOptions, TextAnchor, TextSection } from './labelTypes.js'
import type { Point } from './ShapeBuilder.js'

export {
  CollisionGrid,
  layoutLineLabels,
  lineLabelPaths,
  radialAnchorOffset,
  TextBuilder,
  textOffsetForAnchor,
  variableAnchorShifts,
  type Box,
  type LineLabelPath,
} from './labelPlacement.js'
export type { GlyphLookup, ShapedText, ShapingOptions, TextAnchor, TextJustify, TextSection } from './labelTypes.js'

/** MapLibre's baseline shift of a line of glyphs (SHAPING_DEFAULT_OFFSET), in pixels of a 24 px font. */
const BASELINE_OFFSET = -17

const BREAKABLE = new Set([0x20, 0x09, 0x200b])

/** A character of a label being shaped. */
interface Character {
  codePoint: number
  section: TextSection
  glyph: AtlasGlyph | null
  advance: number
  /** Bidi embedding level: odd runs right to left. */
  level: number
}

/**
 * Whether the text has letters that join (Arabic) or form clusters (Devanagari…): letter spacing would open gaps
 * between them, so such labels take none, as MapLibre does for Arabic.
 */
const hasJoinedScript = (sections: readonly TextSection[]): boolean => {
  for (const section of sections) {
    for (const character of section.text) {
      const codePoint = character.codePointAt(0)!

      if (isArabicScript(codePoint) || isClusterCodePoint(codePoint)) return true
    }
  }

  return false
}

const collectCharacters = (sections: readonly TextSection[], getGlyph: GlyphLookup, spacing: number): Character[] => {
  const characters: Character[] = []

  for (const section of sections) {
    for (const character of section.text) {
      const codePoint = character.codePointAt(0)!
      const glyph = getGlyph(section.fontStack, codePoint)

      characters.push({ codePoint, section, glyph, advance: glyph === null ? 0 : glyph.advance * section.scale + spacing, level: 0 })
    }
  }

  return characters
}

/** Upright characters take their vertical form (punctuation) and advance one em down the column. */
const applyVerticalForms = (characters: readonly Character[], getGlyph: GlyphLookup, spacing: number): void => {
  for (const character of characters) {
    if (!isUprightInVerticalText(character.codePoint)) continue

    const verticalForm = VERTICAL_FORMS.get(character.codePoint)
    const glyph = verticalForm === undefined ? null : getGlyph(character.section.fontStack, verticalForm)

    if (glyph !== null) {
      character.codePoint = verticalForm!
      character.glyph = glyph
    }

    character.advance = character.glyph === null ? 0 : GLYPH_FONT_SIZE * character.section.scale + spacing
  }
}

/** Lines: explicit newlines, then greedy wrapping at breakable characters. */
const breakLines = (characters: readonly Character[], maximumWidth: number): Character[][] => {
  const lines: Character[][] = []
  let line: Character[] = []
  let lineWidth = 0
  let lastBreak = -1

  for (const character of characters) {
    if (character.codePoint === 0x0a) {
      lines.push(line)
      line = []
      lineWidth = 0
      lastBreak = -1
      continue
    }

    line.push(character)
    lineWidth += character.advance
    if (BREAKABLE.has(character.codePoint)) lastBreak = line.length - 1

    if (lineWidth > maximumWidth && lastBreak > 0) {
      const rest = line.splice(lastBreak + 1)

      line.pop() // the space itself
      lines.push(line)
      line = rest
      lineWidth = rest.reduce((sum, item) => sum + item.advance, 0)
      lastBreak = -1
    }
  }

  lines.push(line)

  return lines
}

/** A line in visual order, with brackets mirrored on right-to-left runs. */
const visualLine = (line: readonly Character[], getGlyph: GlyphLookup, spacing: number): Character[] => {
  return visualOrder(line.map(item => item.level)).map(index => {
    const item = line[index]!
    const mirrored = item.level % 2 === 1 ? mirrorCodePoint(item.codePoint) : item.codePoint

    if (mirrored === item.codePoint) return item

    const glyph = getGlyph(item.section.fontStack, mirrored) ?? item.glyph

    return { ...item, codePoint: mirrored, glyph, advance: glyph === null ? 0 : glyph.advance * item.section.scale + spacing }
  })
}

/** Lays out text in lines (wrapping at spaces), justified and aligned to an anchor. */
export const shapeText = (sections: readonly TextSection[], options: ShapingOptions, getGlyph: GlyphLookup): ShapedText | null => {
  const spacing = hasJoinedScript(sections) ? 0 : options.letterSpacingEms * GLYPH_FONT_SIZE
  const characters = collectCharacters(sections, getGlyph, spacing)
  const bidirectional = hasRightToLeft(characters.map(character => character.codePoint))

  if (bidirectional) resolveParagraphLevels(characters)

  const vertical = options.vertical === true && !bidirectional && characters.some(character => isUprightInVerticalText(character.codePoint))

  if (vertical) applyVerticalForms(characters, getGlyph, spacing)

  const maximumWidth = options.maximumWidthEms > 0 ? options.maximumWidthEms * GLYPH_FONT_SIZE : Infinity
  // Lines break in logical order, then each is drawn in visual order with brackets mirrored on right-to-left runs.
  const trimmed = breakLines(characters, maximumWidth).map(items => {
    const line = trimSpaces(items)

    return bidirectional ? visualLine(line, getGlyph, spacing) : line
  })

  if (trimmed.every(items => items.length === 0)) return null

  if (vertical) return layoutColumns(trimmed, options, spacing)

  return layoutRows(trimmed, options, spacing)
}

/** Horizontal text: each line a row, the first at the top, justified and aligned to the anchor. */
const layoutRows = (rows: ReadonlyArray<readonly Character[]>, options: ShapingOptions, spacing: number): ShapedText => {
  const lineHeight = options.lineHeightEms * GLYPH_FONT_SIZE
  const widths = rows.map(items => items.reduce((sum, item) => sum + item.advance, 0) - (items.length > 0 ? spacing : 0))
  const blockWidth = Math.max(...widths)
  const [horizontalAlign, verticalAlign] = anchorAlignment(options.anchor)
  const justify = options.justify === 'auto' ? horizontalAlign : options.justify === 'left' ? 0 : options.justify === 'right' ? 1 : 0.5
  const shiftX = -horizontalAlign * blockWidth
  const shiftY = (-verticalAlign * rows.length + 0.5) * lineHeight
  const glyphs: ShapedGlyph[] = []

  for (const [lineIndex, items] of rows.entries()) {
    let penX = shiftX + (blockWidth - widths[lineIndex]!) * justify
    const baseline = lineIndex * lineHeight + shiftY + BASELINE_OFFSET

    for (const { glyph, section, advance, codePoint } of items) {
      if (glyph !== null && glyph.width > 0) {
        glyphs.push({
          glyph,
          codePoint,
          x: penX + (glyph.left - GLYPH_BUFFER) * section.scale,
          y: baseline + (-glyph.top - GLYPH_BUFFER) * section.scale,
          scale: section.scale,
          centerX: penX + (advance - spacing) / 2,
        })
      }

      penX += advance
    }
  }

  return {
    glyphs,
    left: shiftX,
    right: shiftX + blockWidth,
    top: shiftY - lineHeight / 2,
    bottom: shiftY - lineHeight / 2 + rows.length * lineHeight,
  }
}

/**
 * Vertical text: each line a column, the first on the right; upright characters centred on the column, one em
 * each, runs of other characters laid as horizontal text and turned 90° clockwise. The block aligns to the anchor
 * as horizontal text does, and `justify` moves short columns down their length.
 */
const layoutColumns = (
  columns: ReadonlyArray<ReadonlyArray<{ codePoint: number; glyph: AtlasGlyph | null; section: TextSection; advance: number }>>,
  options: ShapingOptions,
  spacing: number,
): ShapedText => {
  const columnWidth = options.lineHeightEms * GLYPH_FONT_SIZE
  const lengths = columns.map(items => items.reduce((sum, item) => sum + item.advance, 0) - (items.length > 0 ? spacing : 0))
  const blockWidth = columns.length * columnWidth
  const blockHeight = Math.max(...lengths)
  const [horizontalAlign, verticalAlign] = anchorAlignment(options.anchor)
  const justify = options.justify === 'auto' ? verticalAlign : options.justify === 'left' ? 0 : options.justify === 'right' ? 1 : 0.5
  const shiftX = -horizontalAlign * blockWidth
  const shiftY = -verticalAlign * blockHeight
  const glyphs: ShapedGlyph[] = []

  columns.forEach((items, columnIndex) => {
    const centerX = shiftX + blockWidth - (columnIndex + 0.5) * columnWidth
    let penY = shiftY + (blockHeight - lengths[columnIndex]!) * justify

    for (const { glyph, section, advance, codePoint } of items) {
      if (glyph !== null && glyph.width > 0) {
        if (isUprightInVerticalText(codePoint)) {
          // A horizontal glyph in an em square centred on the column (the baseline as horizontal text puts it).
          const centerY = penY + (GLYPH_FONT_SIZE * section.scale) / 2

          glyphs.push({
            glyph,
            codePoint,
            x: centerX - (glyph.advance * section.scale) / 2 + (glyph.left - GLYPH_BUFFER) * section.scale,
            y: centerY + BASELINE_OFFSET + (-glyph.top - GLYPH_BUFFER) * section.scale,
            scale: section.scale,
            centerX,
          })
        } else {
          // Laid out as horizontal text with its baseline row centred on y = 0, then turned clockwise onto the column.
          const unrotatedY = BASELINE_OFFSET + (-glyph.top - GLYPH_BUFFER) * section.scale

          glyphs.push({
            glyph,
            codePoint,
            x: centerX - unrotatedY,
            y: penY + (glyph.left - GLYPH_BUFFER) * section.scale,
            scale: section.scale,
            centerX,
            rotated: true,
          })
        }
      }

      penY += advance
    }
  })

  return { glyphs, left: shiftX, right: shiftX + blockWidth, top: shiftY, bottom: shiftY + blockHeight }
}

/** Code point ranges that stand upright in vertical text (UAX #50 Vertical_Orientation U or Tu, simplified). */
const UPRIGHT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x11ff], // Hangul Jamo
  [0x2e80, 0x2fdf], // CJK radicals, Kangxi radicals
  [0x2ff0, 0x303f], // ideographic description, CJK symbols and punctuation
  [0x3040, 0x30fb], // Hiragana, Katakana (the prolonged sound mark U+30FC turns)
  [0x30fd, 0x312f], // Katakana, Bopomofo
  [0x3130, 0x318f], // Hangul compatibility Jamo
  [0x3190, 0x31ff], // Kanbun, Bopomofo extended, CJK strokes, Katakana extensions
  [0x3200, 0x4dbf], // enclosed CJK, compatibility, CJK extension A
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xa960, 0xa97f], // Hangul Jamo extended A
  [0xac00, 0xd7ff], // Hangul syllables, Jamo extended B
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe10, 0xfe1f], // vertical forms
  [0xfe30, 0xfe4f], // CJK compatibility forms
  [0xff01, 0xff60], // fullwidth forms
  [0xffe0, 0xffe6], // fullwidth signs
  [0x20000, 0x3ffff], // CJK extensions B and later
]

/** Characters inside the upright ranges that turn instead (UAX #50 Tr or R): dashes, tildes, angle brackets. */
const TURNED_IN_VERTICAL_TEXT = new Set([
  0x301c, 0x301d, 0x301e, 0x301f, 0x3030, 0xff0d, 0xff1c, 0xff1d, 0xff1e, 0xff3f, 0xff5c, 0xff5e, 0xff5f, 0xff60, 0xffe3,
])

/** Whether a character stands upright in a vertical column; others turn 90° clockwise. */
const isUprightInVerticalText = (codePoint: number): boolean => {
  if (codePoint < 0x1100 || TURNED_IN_VERTICAL_TEXT.has(codePoint)) return false

  for (const [start, end] of UPRIGHT_RANGES) if (codePoint >= start && codePoint <= end) return true

  return false
}

/** Punctuation that has a vertical form (Unicode Vertical Forms and CJK Compatibility Forms), as MapLibre swaps it. */
const VERTICAL_FORMS = new Map<number, number>([
  [0xff0c, 0xfe10], // fullwidth comma
  [0x3001, 0xfe11], // ideographic comma
  [0x3002, 0xfe12], // ideographic full stop
  [0xff1a, 0xfe13], // fullwidth colon
  [0xff1b, 0xfe14], // fullwidth semicolon
  [0xff01, 0xfe15], // fullwidth exclamation mark
  [0xff1f, 0xfe16], // fullwidth question mark
  [0x3016, 0xfe17], // white lenticular brackets
  [0x3017, 0xfe18],
  [0xff08, 0xfe35], // fullwidth parentheses
  [0xff09, 0xfe36],
  [0xff5b, 0xfe37], // fullwidth braces
  [0xff5d, 0xfe38],
  [0x3014, 0xfe39], // tortoise shell brackets
  [0x3015, 0xfe3a],
  [0x3010, 0xfe3b], // black lenticular brackets
  [0x3011, 0xfe3c],
  [0x300a, 0xfe3d], // double angle brackets
  [0x300b, 0xfe3e],
  [0x3008, 0xfe3f], // angle brackets
  [0x3009, 0xfe40],
  [0x300c, 0xfe41], // corner brackets
  [0x300d, 0xfe42],
  [0x300e, 0xfe43], // white corner brackets
  [0x300f, 0xfe44],
  [0xff3b, 0xfe47], // fullwidth square brackets
  [0xff3d, 0xfe48],
])

/** Code points to load glyphs for in vertical text besides a text's own: the vertical forms of its punctuation. */
export const verticalFormCodePoints = (text: string): number[] => {
  const extra: number[] = []

  for (const character of text) {
    const verticalForm = VERTICAL_FORMS.get(character.codePointAt(0)!)

    if (verticalForm !== undefined) extra.push(verticalForm)
  }

  return extra
}

/** Resolves bidi levels paragraph by paragraph (between explicit newlines), in place. */
const resolveParagraphLevels = (characters: Array<{ codePoint: number; level: number }>): void => {
  let start = 0

  for (let index = 0; index <= characters.length; index++) {
    if (index < characters.length && characters[index]!.codePoint !== 0x0a) continue

    const paragraph = characters.slice(start, index)
    const levels = resolveLevels(paragraph.map(character => character.codePoint))

    paragraph.forEach((character, offset) => (character.level = levels[offset]!))
    start = index + 1
  }
}

/**
 * Text sections ready to draw: Arabic letters in their contextual presentation forms (lam-alef ligatures too),
 * joined across section boundaries, and each grapheme cluster of a complex script (Devanagari, Thai…) as one
 * glyph drawn by the local font. Sections with neither are returned as they are.
 */
export const shapeSectionsForScripts = (sections: readonly TextSection[], { clusters = true }: { clusters?: boolean } = {}): TextSection[] => {
  const joined = shapeArabicSections(sections)

  // Without a local font to draw clusters with, complex scripts keep their code points (the glyph server's, unshaped).
  if (!clusters || !joined.some(section => needsClusters(section.text))) return joined

  return joined.map(section => ({ ...section, text: substituteClusters(section.text) }))
}

const shapeArabicSections = (sections: readonly TextSection[]): TextSection[] => {
  if (!sections.some(section => needsArabicShaping(section.text))) return [...sections]

  const codePoints: number[] = []
  const owners: number[] = []

  sections.forEach((section, sectionIndex) => {
    for (const character of section.text) {
      codePoints.push(character.codePointAt(0)!)
      owners.push(sectionIndex)
    }
  })
  const shaped = shapeArabicCodePoints(codePoints)
  const texts = sections.map(() => '')

  shaped.codePoints.forEach((codePoint, index) => (texts[owners[shaped.sources[index]!]!] += String.fromCodePoint(codePoint)))

  return sections.map((section, index) => ({ ...section, text: texts[index]! })).filter(section => section.text.length > 0)
}

/** Code points to load glyphs for besides a text's own: the mirrored brackets right-to-left runs draw. */
export const mirroredCodePoints = (text: string): number[] => {
  const extra: number[] = []

  for (const character of text) {
    const codePoint = character.codePointAt(0)!
    const mirrored = mirrorCodePoint(codePoint)

    if (mirrored !== codePoint) extra.push(mirrored)
  }

  return extra
}

const trimSpaces = <Item extends { codePoint: number }>(items: Item[]): Item[] => {
  let start = 0
  let end = items.length

  while (start < end && BREAKABLE.has(items[start]!.codePoint)) start++

  while (end > start && BREAKABLE.has(items[end - 1]!.codePoint)) end--

  return items.slice(start, end)
}

/** Horizontal and vertical alignment (0 to 1) of the text block relative to its anchor. */
const anchorAlignment = (anchor: TextAnchor): [number, number] => {
  const horizontal = anchor.includes('left') ? 0 : anchor.includes('right') ? 1 : 0.5
  const vertical = anchor.startsWith('top') ? 0 : anchor.startsWith('bottom') ? 1 : 0.5

  return [horizontal, vertical]
}

/** Where `layoutPointLabel` puts a shaped label. */
export interface PointLabelPlacement {
  /** The point, in tile units. Default: the origin. */
  anchor?: Point
  /** Converts 24 px font pixels (times the text scale) to tile units. Default: 1. */
  pixelsToUnits?: number
  /** Shift from the anchor, in 24 px font pixels, before the rotation. Default: none. */
  offset?: Point
  /** Default: 0. */
  rotationRadians?: number
  /** Collision box padding, in tile units. Default: 0. */
  paddingUnits?: number
}

const ORIGIN: Point = { x: 0, y: 0 }

/** Places a shaped label at a point. Returns the glyph quads and collision boxes. */
export const layoutPointLabel = (shaped: ShapedText, placement: PointLabelPlacement = {}): { quads: GlyphQuad[]; boxes: Box[] } => {
  const { anchor = ORIGIN, pixelsToUnits = 1, offset = ORIGIN, rotationRadians = 0, paddingUnits = 0 } = placement
  const cosine = Math.cos(rotationRadians)
  const sine = Math.sin(rotationRadians)
  const transform = (x: number, y: number): Point => {
    const px = (x + offset.x) * pixelsToUnits
    const py = (y + offset.y) * pixelsToUnits

    return { x: anchor.x + px * cosine - py * sine, y: anchor.y + px * sine + py * cosine }
  }
  const quads = shaped.glyphs.map(({ glyph, x, y, scale, rotated }) => {
    const width = (glyph.width + GLYPH_BUFFER * 2) * scale
    const height = (glyph.height + GLYPH_BUFFER * 2) * scale
    // Corners in the bitmap's order (top-left, top-right, bottom-right, bottom-left); turned clockwise when rotated.
    const corners: GlyphQuad['corners'] =
      rotated === true
        ? [transform(x, y), transform(x, y + width), transform(x - height, y + width), transform(x - height, y)]
        : [transform(x, y), transform(x + width, y), transform(x + width, y + height), transform(x, y + height)]

    return { glyph, corners }
  })
  const corners = [
    transform(shaped.left, shaped.top),
    transform(shaped.right, shaped.top),
    transform(shaped.right, shaped.bottom),
    transform(shaped.left, shaped.bottom),
  ]
  const box = boundsOf(corners, paddingUnits)

  return { quads, boxes: [box] }
}
