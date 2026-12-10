/** Exact RGBA bytes of a decoded image. */
export interface DecodedImageBytes {
  width: number
  height: number
  data: Uint8Array
}

/**
 * Decodes image bytes with `createImageBitmap` and reads the pixels back from an `OffscreenCanvas` (workers and pages),
 * keeping them exact: no premultiplication, no colour conversion. `missingContextMessage` is the error when the browser has
 * no 2D context there, and states the fix.
 *
 * @internal
 */
export const decodeImageBytes = async (bytes: ArrayBuffer, missingContextMessage: string): Promise<DecodedImageBytes> => {
  const bitmap = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })

  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d', { willReadFrequently: true })

    if (context === null) throw new Error(missingContextMessage)

    context.drawImage(bitmap, 0, 0)
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height)

    return { width: bitmap.width, height: bitmap.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
  } finally {
    bitmap.close()
  }
}
