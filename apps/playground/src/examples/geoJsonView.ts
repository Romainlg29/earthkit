import type { Earth, GeographicBounds } from '@earthkit/globe'

// Leave space for the example sidebar. On a phone it covers the lower part of the map instead.
const filePadding = ({ viewportWidthPixels: width, viewportHeightPixels: height }: Earth['camera']) => {
  const gap = Math.min(60, width / 6, height / 6)

  return width > 600
    ? { leftPixels: 352 + gap, rightPixels: gap, topPixels: gap, bottomPixels: gap * 1.5 }
    : { leftPixels: gap, rightPixels: gap, topPixels: gap, bottomPixels: height / 2 }
}

export const frameFile = (earth: Earth, bounds: GeographicBounds) => {
  const { camera } = earth
  const frame = () => {
    if (!camera.ready || earth.view.transitioning) return

    earth.removeEventListener('update', frame)
    const view = camera.cameraForBounds(bounds, { paddingPixels: filePadding(camera), maximumZoom: 15 })

    if (view?.center === undefined) return

    // Fit on the map plane. A flight that follows coarse terrain can end too close when finer tiles arrive.
    const [longitude, latitude] = view.center

    void camera.flyTo({ ...view, center: [longitude, latitude, 0] })
  }

  earth.addEventListener('update', frame)
  frame()

  return () => earth.removeEventListener('update', frame)
}
