import {
  geocoderExample,
  compareExample,
  controllersExample,
  sdfExample,
  effectsExample,
  afterburnerExample,
  embeddedExample,
  starsExample,
} from './examplesTools.mjs'

import { physicsExample } from './examplesPhysics.mjs'

export const LIST_GALLERY = [
  ['examples/geocoder', geocoderExample],
  ['examples/compare', compareExample],
  ['examples/controllers', controllersExample],
  ['examples/physics', physicsExample],
  ['examples/sdf', sdfExample],
  ['examples/effects', effectsExample],
  ['examples/afterburner', afterburnerExample],
  ['examples/embedded', embeddedExample],
  ['examples/stars', () => starsExample()],
  ['examples/stars-webgl2', () => starsExample('&webgl', 'webgl2')],
]
