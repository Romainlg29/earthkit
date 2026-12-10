// The names an app owns, so a JSDoc example can use them without declaring them: its camera, its earth, its draw.
import type { Earth } from '@earthkit/globe'
import type { PerspectiveCamera, Scene } from 'three'

declare global {
  const earth: Earth
  const camera: PerspectiveCamera
  const scene: Scene
  const domElement: HTMLElement
  const canvas: HTMLCanvasElement
}
