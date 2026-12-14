/** A closed square ring from `min` to `max` on both axes, in tile units. */
export const square = (min: number, max: number) =>
  [
    [min, min],
    [max, min],
    [max, max],
    [min, max],
    [min, min],
  ] as Array<[number, number]>
