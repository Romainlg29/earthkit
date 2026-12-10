/**
 * Sorts an array in place with a heapsort, allocating nothing. `Array.prototype.sort` copies the array into a work
 * buffer on every call, which adds up for the labels placed several times a second. Not stable: the comparator must
 * order every pair of distinct items (label placement ends on a unique `order`).
 *
 * @example
 * ```ts no-check
 * sortInPlace(labels, (a, b) => a.order - b.order)
 * ```
 */
export const sortInPlace = <T>(items: T[], compare: (a: T, b: T) => number): void => {
  const count = items.length

  for (let root = (count >> 1) - 1; root >= 0; root--) siftDown(items, root, count, compare)

  for (let end = count - 1; end > 0; end--) {
    const largest = items[0]!

    items[0] = items[end]!
    items[end] = largest
    siftDown(items, 0, end, compare)
  }
}

const siftDown = <T>(items: T[], from: number, count: number, compare: (a: T, b: T) => number): void => {
  const moving = items[from]!
  let root = from

  for (;;) {
    let child = 2 * root + 1

    if (child >= count) break

    if (child + 1 < count && compare(items[child]!, items[child + 1]!) < 0) child++

    if (compare(moving, items[child]!) >= 0) break

    items[root] = items[child]!
    root = child
  }

  items[root] = moving
}
