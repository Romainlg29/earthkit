/** The two triangles sharing an edge, as the flip reads them: the edge `start` to `end`, and the corner across it in each. */
interface EdgeQuad {
  start: number
  end: number
  apex: number
  across: number
  first: number
  second: number
}

/** Lawson's flips over a triangulation: the state of one `makeDelaunay` call. */
class DelaunayFlips {
  protected readonly vertices: number
  /** Each directed edge (a to b, as a × vertices + b) to the triangle holding it. */
  protected readonly owner = new Map<number, number>()
  protected readonly stack: number[] = []
  protected readonly quad: EdgeQuad = { start: 0, end: 0, apex: 0, across: 0, first: 0, second: 0 }

  constructor(
    protected readonly flat: readonly number[],
    protected readonly indices: number[],
  ) {
    this.vertices = flat.length / 2
    for (let triangle = 0; triangle * 3 < indices.length; triangle++) {
      for (let corner = 0; corner < 3; corner++) {
        const start = indices[triangle * 3 + corner]!
        const end = indices[triangle * 3 + ((corner + 1) % 3)]!

        this.owner.set(this.key(start, end), triangle)
        this.stack.push(this.key(start, end))
      }
    }
  }

  protected key(start: number, end: number): number {
    return start * this.vertices + end
  }

  protected x(index: number): number {
    return this.flat[index * 2]!
  }

  protected y(index: number): number {
    return this.flat[index * 2 + 1]!
  }

  protected orientation(first: number, second: number, third: number): number {
    return (this.x(second) - this.x(first)) * (this.y(third) - this.y(first)) - (this.x(third) - this.x(first)) * (this.y(second) - this.y(first))
  }

  protected opposite(triangle: number, start: number): number {
    for (let corner = 0; corner < 3; corner++) if (this.indices[triangle * 3 + corner] === start) return this.indices[triangle * 3 + ((corner + 2) % 3)]!

    return -1
  }

  /** Whether the corner across the edge is inside the circumcircle of the other triangle (counter-clockwise). */
  protected insideCircumcircle({ start, end, apex, across }: EdgeQuad): boolean {
    const adx = this.x(start) - this.x(across)
    const ady = this.y(start) - this.y(across)
    const bdx = this.x(end) - this.x(across)
    const bdy = this.y(end) - this.y(across)
    const cdx = this.x(apex) - this.x(across)
    const cdy = this.y(apex) - this.y(across)
    const ad = adx * adx + ady * ady
    const bd = bdx * bdx + bdy * bdy
    const cd = cdx * cdx + cdy * cdy
    const determinant = adx * (bdy * cd - bd * cdy) - ady * (bdx * cd - bd * cdx) + ad * (bdx * cdy - bdy * cdx)

    return determinant > 1e-9 * Math.max(ad, bd, cd) ** 2
  }

  /** Whether the new diagonal crosses the old one: start and end on either side of apex to across. */
  protected diagonalCrosses({ start, end, apex, across }: EdgeQuad): boolean {
    return this.orientation(apex, across, start) < 0 && this.orientation(apex, across, end) > 0
  }

  protected flip({ start, end, apex, across, first, second }: EdgeQuad): void {
    const owner = this.owner

    owner.delete(this.key(start, end))
    owner.delete(this.key(end, apex))
    owner.delete(this.key(apex, start))
    owner.delete(this.key(end, start))
    owner.delete(this.key(start, across))
    owner.delete(this.key(across, end))

    const indices = this.indices

    indices[first * 3] = start
    indices[first * 3 + 1] = across
    indices[first * 3 + 2] = apex
    indices[second * 3] = across
    indices[second * 3 + 1] = end
    indices[second * 3 + 2] = apex
    owner.set(this.key(start, across), first)
    owner.set(this.key(across, apex), first)
    owner.set(this.key(apex, start), first)
    owner.set(this.key(across, end), second)
    owner.set(this.key(end, apex), second)
    owner.set(this.key(apex, across), second)

    this.stack.push(this.key(start, across), this.key(across, end), this.key(end, apex), this.key(apex, start))
  }

  /** Reads the edge on the stack into `quad`; false when it has no triangle on one side (a ring) or does not need a flip. */
  protected readQuad(edge: number): boolean {
    const quad = this.quad
    const start = Math.floor(edge / this.vertices)
    const end = edge - start * this.vertices
    const first = this.owner.get(this.key(start, end))
    const second = this.owner.get(this.key(end, start))

    if (first === undefined || second === undefined) return false

    quad.start = start
    quad.end = end
    quad.first = first
    quad.second = second
    quad.apex = this.opposite(first, start)
    quad.across = this.opposite(second, end)

    return this.insideCircumcircle(quad) && this.diagonalCrosses(quad)
  }

  run(): void {
    // Lawson's flips always end; the budget only guards against rounding cycling them.
    let budget = this.indices.length * 64

    while (this.stack.length > 0 && budget-- > 0) {
      if (this.readQuad(this.stack.pop()!)) this.flip(this.quad)
    }
  }
}

/**
 * Flips the diagonals of a triangulation (counter-clockwise triangles over `flat` 2D points) until it is Delaunay:
 * no point inside another triangle's circumcircle, so no long thin slivers. Edges with one triangle (the rings) stay.
 *
 * @internal
 */
export const makeDelaunay = (flat: readonly number[], indices: number[]): void => {
  new DelaunayFlips(flat, indices).run()
}
