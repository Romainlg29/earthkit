import type { KmlNode } from './node.js'

/** A style as `simplestyle` properties, the names GeoJSON tools use.
 * @internal */
export type Simplestyle = Map<string, number | string>

// KML writes aabbggrr
const color = (style: Simplestyle, key: string, value: string): void => {
  const parts = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value)

  if (parts === null) return

  const [, alpha, blue, green, red] = parts

  style.set(key, `#${red}${green}${blue}`)
  if (key !== 'marker-color') style.set(`${key}-opacity`, Math.round((Number.parseInt(alpha!, 16) / 255) * 1000) / 1000)
}

/** @internal */
export const styleOf = (node: KmlNode): Simplestyle => {
  const style: Simplestyle = new Map()
  const line = node.child('LineStyle')
  const poly = node.child('PolyStyle')

  color(style, 'marker-color', node.child('IconStyle')?.value('color') ?? '')
  color(style, 'stroke', line?.value('color') ?? '')
  const widthText = line?.value('width') ?? ''
  const width = widthText === '' ? Number.NaN : Number(widthText)

  if (Number.isFinite(width)) style.set('stroke-width', width)

  color(style, 'fill', poly?.value('color') ?? '')
  if (poly?.value('fill') === '0') style.set('fill-opacity', 0)

  if (poly?.value('outline') === '0') style.set('stroke-opacity', 0)

  return style
}

/** The styles of a document by their id, with each StyleMap's normal style.
 * @internal */
export class StyleSheet {
  protected readonly styles = new Map<string, Simplestyle>()
  protected readonly maps = new Map<string, string>()

  add(node: KmlNode): void {
    const id = node.attributes.get('id')

    if (id === undefined) return

    if (node.name === 'Style') this.styles.set(id, styleOf(node))
    else if (node.name === 'CascadingStyle') {
      // Google Earth on the web gives the id to this wrapper rather than to the style in it
      const inner = node.child('Style')

      if (inner !== undefined) this.styles.set(id, styleOf(inner))
    } else {
      const normal = node.children.find(pair => pair.name === 'Pair' && pair.value('key') === 'normal')

      if (normal === undefined) return

      const inline = normal.child('Style')

      if (inline === undefined) this.maps.set(id, normal.value('styleUrl'))
      else this.styles.set(id, styleOf(inline))
    }
  }

  /** The style a `styleUrl` names, or undefined when it is not known (yet). Only styles of this file count. */
  styleAt(url: string): Simplestyle | undefined {
    // `other.kml#red` names another file's style; a bare `red` this one's
    if (url.indexOf('#') > 0) return undefined

    const id = url.startsWith('#') ? url.slice(1) : url
    const mapped = this.maps.get(id)

    return this.styles.get(mapped === undefined ? id : mapped.slice(mapped.indexOf('#') + 1))
  }
}

/** A placemark's own `StyleMap`, for its normal state.
 * @internal */
export const normalStyleOf = (map: KmlNode | undefined, sheet: StyleSheet): Simplestyle | undefined => {
  const pair = map?.children.find(child => child.name === 'Pair' && child.value('key') === 'normal')

  if (pair === undefined) return undefined

  const inline = pair.child('Style')

  return inline === undefined ? sheet.styleAt(pair.value('styleUrl')) : styleOf(inline)
}
