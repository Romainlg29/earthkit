import { deflateSync } from 'node:zlib'

const CRC_TABLE = Array.from({ length: 256 }, (_entry, index) => {
  let value = index

  for (let k = 0; k < 8; k++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1

  return value >>> 0
})

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff

  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)

  return (crc ^ 0xffffffff) >>> 0
}

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)

  view.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))

  return out
}

/** Encodes an RGBA image (straight alpha) as PNG. */
export const encodePngRgba = (width: number, height: number, rgba: (x: number, y: number) => [number, number, number, number]): Uint8Array => {
  const raw = new Uint8Array((width * 4 + 1) * height)

  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0
    for (let x = 0; x < width; x++) raw.set(rgba(x, y), y * (width * 4 + 1) + 1 + x * 4)
  }

  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)

  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, 6, 0, 0, 0], 8) // 8 bits, RGBA
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0

  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }

  return out
}

/** Encodes an RGB image as PNG. */
export const encodePng = (width: number, height: number, rgb: (x: number, y: number) => [number, number, number]): Uint8Array => {
  const raw = new Uint8Array((width * 3 + 1) * height)

  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0
    for (let x = 0; x < width; x++) {
      const [red, green, blue] = rgb(x, y)
      const pixelOffset = y * (width * 3 + 1) + 1 + x * 3

      raw[pixelOffset] = red
      raw[pixelOffset + 1] = green
      raw[pixelOffset + 2] = blue
    }
  }

  const header = new Uint8Array(13)
  const hv = new DataView(header.buffer)

  hv.setUint32(0, width)
  hv.setUint32(4, height)
  header.set([8, 2, 0, 0, 0], 8)
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0

  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }

  return out
}

/** A Web Mercator XYZ tile: colour bands by latitude, a grid at tile edges, so seams and offsets are visible. */
export const imageryTile = (z: number, x: number, y: number): Uint8Array => {
  const size = 256

  return encodePng(size, size, (px, py) => {
    const edge = px < 2 || py < 2

    if (edge) return [255, 255, 255]

    const mercatorY = Math.PI - (2 * Math.PI * (y + py / size)) / 2 ** z
    const latitude = (180 / Math.PI) * Math.atan(Math.sinh(mercatorY))
    const longitude = ((x + px / size) / 2 ** z) * 360 - 180
    const band = Math.floor((latitude + 90) / 10) % 2
    const checker = (Math.floor((longitude + 180) / 10) + band) % 2

    return checker ? [46, 125, 50] : [139, 195, 74]
  })
}
