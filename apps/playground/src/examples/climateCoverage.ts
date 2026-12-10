/**
 * A coverage map painted from the climate's cloud belts (plate carrée, 512 × 256): the cloudy band along the equator
 * (the intertropical convergence zone), the clear subtropics where the deserts are, and the storm tracks of the middle
 * latitudes, broken into patches. Stands in for a satellite cloud product an app would pass by URL.
 */
export const paintClimateCoverage = async (): Promise<string> => {
  // Off screen and kept on the CPU, encoded asynchronously: a PNG encode of an on-screen canvas blocked the page.
  const canvas = new OffscreenCanvas(512, 256)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  const gradient = context.createLinearGradient(0, 0, 0, 256)

  // Latitude 90° N at the top to 90° S at the bottom: grey values are the cover.
  for (const [latitude, cover] of [
    [90, 0.5],
    [60, 0.85],
    [45, 0.7],
    [30, 0.15],
    [15, 0.3],
    [5, 0.9],
    [-5, 0.8],
    [-15, 0.3],
    [-30, 0.1],
    [-45, 0.75],
    [-60, 0.9],
    [-90, 0.4],
  ] as const) {
    const grey = Math.round(cover * 255)

    gradient.addColorStop((90 - latitude) / 180, `rgb(${grey}, ${grey}, ${grey})`)
  }

  context.fillStyle = gradient
  context.fillRect(0, 0, 512, 256)
  // Breaks along the belts, so the map is not a set of rings.
  for (let index = 0; index < 60; index++) {
    const x = (index * 197) % 512
    const y = 20 + ((index * 89) % 216)

    context.fillStyle = index % 2 === 0 ? 'rgba(0, 0, 0, 0.35)' : 'rgba(255, 255, 255, 0.25)'
    context.beginPath()
    context.ellipse(x, y, 30 + (index % 5) * 8, 10 + (index % 3) * 5, 0, 0, Math.PI * 2)
    context.fill()
  }

  return URL.createObjectURL(await canvas.convertToBlob({ type: 'image/png' }))
}
