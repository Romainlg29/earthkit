import { attribute, sRGBTransferEOTF, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

/**
 * A vertex colour attribute in linear space, as three's materials work: colours arrive as sRGB bytes (8-bit linear would
 * band in the darks).
 *
 * @internal
 */
export const linearColor = (attributeName: string) => {
  const color = attribute<'vec4'>(attributeName, 'vec4')

  return vec4(sRGBTransferEOTF(color.rgb) as unknown as Node<'vec3'>, color.a)
}
