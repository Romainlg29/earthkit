import { describe, expect, expectTypeOf, it } from 'vitest'

import type { StyleFilter, StyleLayerLayout, StyleLayerOptions, StyleLayerPaint, StylePropertyValue, StyleSpecification } from '../src/vector/index.js'
import { StyleLayer as StyleLayerImpl } from '../src/vector/index.js'
import { StyleLayer, type StyleLayerProps } from '../src/react/index.js'

// The types are checked by `pnpm typecheck` (the @ts-expect-error lines must fail to compile); vitest runs the file for the runtime asserts.
describe('style-spec types, paint, layout and filters', () => {
  it('types paint and layout per layer type', () => {
    expectTypeOf<StyleLayerPaint<'fill'>['fill-color']>().not.toBeAny()
    expectTypeOf<StyleLayerPaint<'fill'>>().not.toHaveProperty('line-color')
    expectTypeOf<StyleLayerLayout<'line'>>().toHaveProperty('line-join')
    expectTypeOf<StyleLayerLayout<'line'>>().not.toHaveProperty('text-field')
    const fill: StyleLayerOptions = { id: 'water', type: 'fill', source: 'map', paint: { 'fill-color': '#2a6fdb', 'fill-opacity': 0.5 } }

    expect(new StyleLayerImpl(fill).id).toBe('water')
  })

  it('rejects a property of another layer type or a misspelled one', () => {
    // @ts-expect-error `line-color` is not a fill property
    const wrongType: StyleLayerOptions = { id: 'a', type: 'fill', source: 'map', paint: { 'line-color': '#fff' } }
    // @ts-expect-error `fill-colour` is misspelled
    const misspelled: StyleLayerOptions = { id: 'b', type: 'fill', source: 'map', paint: { 'fill-colour': '#fff' } }
    // @ts-expect-error `fill-opacity` takes a number, not a string
    const wrongValue: StyleLayerOptions = { id: 'c', type: 'fill', source: 'map', paint: { 'fill-opacity': 'half' } }
    // @ts-expect-error the type `watter` is not a built-in layer type
    const wrongName: StyleLayerOptions = { id: 'd', type: 'watter', source: 'map' }

    expect([wrongType, misspelled, wrongValue, wrongName]).toHaveLength(4)
  })

  it('rejects wrong properties in JSX and in the vanilla class', () => {
    // @ts-expect-error `fill-colour` is misspelled
    void (() => <StyleLayer id="a" type="fill" source="map" paint={{ 'fill-colour': '#fff' }} />)
    // @ts-expect-error `watter` is not a layer type
    void (() => <StyleLayer id="b" type="watter" source="map" />)
    // @ts-expect-error `fill-opacity` takes a number
    void (() => <StyleLayer id="c" type="fill" source="map" paint={{ 'fill-opacity': 'half' }} />)
    // @ts-expect-error `fill-colour` is misspelled
    void new StyleLayerImpl({ id: 'd', type: 'fill', source: 'map', paint: { 'fill-colour': '#fff' } })
    // @ts-expect-error a built-in type cannot be passed as a custom one
    const shadow: StyleLayerOptions<'fill'> = { id: 'e', type: 'fill', source: 'map', paint: { 'fill-colour': '#fff' } }

    expect(shadow).toBeDefined()
  })

  it('has no source or filter on a background layer', () => {
    const background: StyleLayerOptions = { id: 'sea', type: 'background', paint: { 'background-color': '#9fc4e4' } }
    // @ts-expect-error a background layer reads no source
    const withSource: StyleLayerOptions = { id: 'sea', type: 'background', source: 'map' }

    expect([background, withSource]).toHaveLength(2)
  })

  it('types filters as MapLibre filters', () => {
    const legacy: StyleFilter = ['==', 'class', 'city']
    const expression: StyleFilter = ['all', ['has', 'name'], ['>', ['get', 'rank'], 3]]
    // @ts-expect-error a filter is an array or a boolean
    const wrong: StyleFilter = 'class == city'

    expectTypeOf(legacy).toExtend<StyleLayerOptions['filter']>()
    expect([legacy, expression, wrong]).toHaveLength(3)
  })
})

describe('style-spec types, custom layer types and typed documents', () => {
  it('names custom layer types as a generic argument', () => {
    const custom: StyleLayerOptions<'striped-fill'> = {
      id: 'lake',
      type: 'striped-fill',
      source: 'map',
      paint: { 'striped-fill-color': '#2f7fd8', 'striped-fill-stripe-width-pixels': 5 },
    }
    // @ts-expect-error the type is not registered as a generic argument
    const unnamed: StyleLayerOptions = { id: 'lake', type: 'striped-fill', source: 'map' }

    expectTypeOf<StyleLayerProps<'striped-fill'>>().toExtend<StyleLayerOptions<'striped-fill'>>()
    expect([custom, unnamed]).toHaveLength(2)
  })

  it('takes a typed style document and typed property values', () => {
    expectTypeOf<StyleSpecification['version']>().toEqualTypeOf<8>()
    expectTypeOf<Parameters<InstanceType<typeof import('../src/index.js').MapStyleSource>['setPaintProperty']>[2]>().toEqualTypeOf<
      StylePropertyValue | undefined
    >()
    expectTypeOf<Parameters<InstanceType<typeof import('../src/index.js').MapStyleSource>['setFilter']>[1]>().toEqualTypeOf<StyleFilter | null | undefined>()
    expectTypeOf<ConstructorParameters<typeof import('../src/index.js').MapStyleSource>[0]['style']>().toEqualTypeOf<StyleSpecification | undefined>()
  })
})
