import { describe, expect, it } from 'vitest'

import { GeoJSONProvider, normalizeText } from '../src/index.js'
import { local } from './helpers/places.js'

describe('normalizeText', () => {
  it('drops case, accents and punctuation', () => {
    expect(normalizeText('  Genève-Cornavin ')).toBe('geneve cornavin')
    expect(normalizeText("L'Aiguille du Midi")).toBe('l aiguille du midi')
  })

  it('folds Latin letters that do not decompose into a base letter and a mark', () => {
    expect(normalizeText('Tromsø')).toBe('tromso')
    expect(normalizeText('Đà Nẵng')).toBe('da nang')
    expect(normalizeText('Straße')).toBe('strasse')
    expect(normalizeText('Łódź')).toBe('lodz')
    expect(normalizeText('Ærøskøbing')).toBe('aeroskobing')
    expect(normalizeText('Cœur')).toBe('coeur')
    expect(normalizeText('Iğdır')).toBe('igdir')
  })
})

describe('GeoJSONProvider', () => {
  const options = { limit: 10, autocomplete: true }

  it('finds Tromsø by its ASCII spelling and keeps the original name', async () => {
    const provider = new GeoJSONProvider({
      features: [{ type: 'Feature', properties: { name: 'Tromsø' }, geometry: { type: 'Point', coordinates: [18.96, 69.65] } }],
    })

    expect((await provider.search('tromso', options))[0]?.name).toBe('Tromsø')
  })

  it('finds names without accents or case, the closest match first', async () => {
    const results = await local().search('mont', options)

    // Names starting with it, then a word starting with it.
    expect(results.map(each => each.name)).toEqual(['Montreux', 'Mont Blanc', 'Chamonix-Mont-Blanc'])
    expect((await local().search('geneve', options))[0]?.name).toBe('Genève')
    expect((await local().search('GENEVA', options))[0]?.name).toBe('Genève')
    expect((await local().search('blanc mont', options)).map(each => each.name)).toEqual(['Mont Blanc', 'Chamonix-Mont-Blanc'])
  })

  it('breaks ties by distance to the proximity', async () => {
    // 'Montreux' and 'Mont Blanc' both start with 'mont': the one nearer the view wins.
    const nearMontreux = await local().search('mont', { ...options, proximity: [6.9, 46.4] })

    expect(nearMontreux.map(each => each.name)).toEqual(['Montreux', 'Mont Blanc', 'Chamonix-Mont-Blanc'])
    const nearBlanc = await local().search('mont', { ...options, proximity: [6.86, 45.83] })

    expect(nearBlanc.map(each => each.name)).toEqual(['Mont Blanc', 'Montreux', 'Chamonix-Mont-Blanc'])
  })

  it('makes results with the description, the bounds of non-points, and skips features with no name', async () => {
    const provider = local()

    expect(provider.size).toBe(6)
    const [chamonix] = await provider.search('chamonix', options)

    expect(chamonix).toMatchObject({
      id: 'geojson:chamonix',
      description: 'Haute-Savoie',
      bounds: null,
      category: 'point',
      position: [6.87, expect.anything()],
    })
    const [lake] = await provider.search('leman', options)

    expect(lake).toMatchObject({ bounds: { westDegrees: 6.1, southDegrees: 46.2, eastDegrees: 6.9, northDegrees: 46.5 }, position: [6.5, 46.35] })
  })

  it('keeps to the bounds', async () => {
    const results = await local().search('mont', { ...options, bounds: { westDegrees: 6.8, southDegrees: 45.8, eastDegrees: 6.88, northDegrees: 46 } })

    expect(results.map(each => each.name)).toEqual(['Mont Blanc', 'Chamonix-Mont-Blanc'])
  })

  it('reverse geocodes: near points and lines first, then the polygons around', async () => {
    const onLake = await local().reverse([6.15, 46.205], { limit: 5 })

    expect(onLake.map(each => each.name)).toEqual(['Lac Léman'])
    const nearGeneva = await local().reverse([6.1405, 46.2], { limit: 5 })

    expect(nearGeneva.map(each => each.name)).toEqual(['Genève', 'Lac Léman'])
    const onTrail = await local().reverse([6.55, 46.001], { limit: 5 })

    expect(onTrail.map(each => each.name)).toEqual(['Tour du Lac'])
    expect(await local().reverse([0, 0], { limit: 5 })).toEqual([])
  })
})
