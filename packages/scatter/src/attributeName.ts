/**
 * The name of the per-instance attribute holding the scatter's number `name` (`attributes`): `hue` is `scatterHue`.
 * @example
 * import { scatterAttributeName } from '@earthkit/scatter'
 *
 * const name = scatterAttributeName('hue') // 'scatterHue'
 */
export const scatterAttributeName = (name: string): string => {
  return `scatter${name.charAt(0).toUpperCase()}${name.slice(1)}`
}
