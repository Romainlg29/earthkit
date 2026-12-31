/** An element of the parts of a KML file that are read whole, such as a Placemark.
 * @internal */
export class KmlNode {
  text = ''
  readonly children: KmlNode[] = []

  constructor(
    readonly name: string,
    readonly attributes: Map<string, string>,
  ) {}

  child(name: string): KmlNode | undefined {
    return this.children.find(child => child.name === name)
  }

  /** The trimmed text of a child, or `''`. */
  value(name: string): string {
    return this.child(name)?.text.trim() ?? ''
  }
}
