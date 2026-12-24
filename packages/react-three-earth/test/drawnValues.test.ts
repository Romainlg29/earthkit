import { expect, it } from 'vitest'

import { DrawnValues } from '../src/atmosphere/DrawnValues.js'

const VALUES = 200

const followAll = (values: DrawnValues, changed = -1): boolean => {
  values.begin()
  for (let index = 0; index < VALUES; index++) values.follow(index === changed ? -1 : index + 0.5)

  return values.stale
}

it('sees a change in any of many values, past the room it starts with', () => {
  const values = new DrawnValues(Infinity)

  expect(followAll(values)).toBe(true)
  values.drawn()
  expect(followAll(values)).toBe(false)
  expect(followAll(values, 0)).toBe(true)
  expect(followAll(values, VALUES - 1)).toBe(true)
  expect(followAll(values)).toBe(false)
})

it('is stale until drawn again once invalidated', () => {
  const values = new DrawnValues(Infinity)

  followAll(values)
  values.drawn()
  values.invalidate()
  expect(followAll(values)).toBe(true)
  values.drawn()
  expect(followAll(values)).toBe(false)
})
