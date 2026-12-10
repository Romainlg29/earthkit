import { useInstance, useInstallPlugin } from '@earthkit/globe/react'
import { use, useImperativeHandle, useLayoutEffect, useMemo, useRef, type ReactNode, type Ref } from 'react'

import { ScatterContext } from './context.js'
import { Scatter as ScatterImpl, type ScatterOptions } from '../Scatter.js'
import { ScatterDensityMap, validateScatterDensityMapOptions, type ScatterDensityMapOptions } from '../ScatterDensityMap.js'
import { ScatterFeatureMap, validateScatterFeatureMapOptions, type ScatterFeatureMapOptions } from '../ScatterFeatureMap.js'

/** The settings that `<ScatterGroundTint>`, `<ScatterContactShadow>` and `<ScatterWindSway>` own. */
export type ScatterPartSettings = 'groundTint' | 'groundTintOpacity' | 'contactShadowOpacity' | 'contactShadowRadius' | 'contactShadowDistanceMeters' | 'windSwayDegrees' | 'windDirectionDegrees' | 'windSwayFrequencyHertz'

export interface ScatterProps extends Omit<ScatterOptions, ScatterPartSettings> {
  /** The `Scatter` plugin, for `scatter.inspect()` or `setSettings` outside React. */
  ref?: Ref<ScatterImpl>
  /**
   * A `<ScatterDensitySource>` or `<ScatterFeatureSource>`, to place objects from the app's data instead of the procedural patches. Pass this or the
   * `densityMap` prop (one `ScatterDensityMap` shared by several scatters, which fetches each image once), not both.
   */
  children?: ReactNode
}

/**
 * Objects scattered on the terrain inside `<Earth>`: installs a `Scatter` plugin while mounted and applies its settings
 * as they change. `name`, `geometry`, `material`, `maximumInstancesPerTile`, `createWorker` and `levelsOfDetail`
 * make a new plugin when they change (arrays by identity: create them once). `geometry` is required (the package ships no objects); every placement rule is a
 * setting with a default (`ScatterSettings`). The ground tint, the contact shadows and the wind sway are children: `<ScatterGroundTint>`, `<ScatterContactShadow>` and `<ScatterWindSway>`. Give each scatter its own `name` when you use several, and create geometries and materials
 * once (outside render or with `useMemo`), or each render makes a new plugin. To scatter on your own meshes instead of the
 * terrain, pass the object holding them as `surface` (a `<group ref={setSurface}>` around them). To keep clear of another
 * scatter's objects, pass `avoid` with its plugin (from its `ref`).
 *
 * ```tsx
 * <Earth>
 *   <Terrain><QuantizedMeshSource url={url} /></Terrain>
 *   <RenderPipeline>
 *     <Atmosphere />
 *   </RenderPipeline>
 *   <Scatter name="trees" geometry={treeGeometry} material={treeMaterial} slopeDegrees={[0, 35]}>
 *     <ScatterContactShadow opacity={0.6} />
 *   </Scatter>
 *   <Scatter name="rocks" geometry={rockGeometry} spacingMeters={12} slopeDegrees={[12, 65]} alignToSurface={1} seed={3} />
 * </Earth>
 * ```
 */
export const Scatter = ({ ref, children, name, geometry, material, maximumInstancesPerTile, createWorker, densityMap, surface, levelsOfDetail, avoid, ...settings }: ScatterProps) => {
  const scatter = useInstance(
    () => new ScatterImpl({ name, geometry, material, maximumInstancesPerTile, createWorker, levelsOfDetail, ...settings }),
    // Settings, the density map and the surface apply below without a new plugin.
    [name, geometry, material, maximumInstancesPerTile, createWorker, levelsOfDetail],
  )
  useInstallPlugin(scatter)
  const key = JSON.stringify(settings)
  useLayoutEffect(() => {
    // The part-owned settings belong to the children, which mounted first.
    const { settings: current } = scatter
    scatter.setSettings({ ...settings, groundTint: current.groundTint, groundTintOpacity: current.groundTintOpacity, contactShadowOpacity: current.contactShadowOpacity, contactShadowRadius: current.contactShadowRadius, contactShadowDistanceMeters: current.contactShadowDistanceMeters, windSwayDegrees: current.windSwayDegrees, windDirectionDegrees: current.windDirectionDegrees, windSwayFrequencyHertz: current.windSwayFrequencyHertz })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scatter, key])
  // The prop's map, set while it is passed; left alone without it, for a <ScatterDensitySource> child.
  const propMap = useRef<typeof densityMap>(undefined)
  useLayoutEffect(() => {
    if (densityMap !== undefined) scatter.setDensityMap(densityMap)
    else if (propMap.current != null && scatter.densityMap === propMap.current) scatter.setDensityMap(null)
    propMap.current = densityMap
  }, [scatter, densityMap])
  useLayoutEffect(() => {
    scatter.setSurface(surface ?? null)
  }, [scatter, surface])
  // The same scatters and gaps change nothing: a new array each render is fine.
  useLayoutEffect(() => {
    scatter.setAvoid(avoid ?? [])
  }, [scatter, avoid])
  useImperativeHandle(ref, () => scatter, [scatter])
  return <ScatterContext value={scatter}>{children}</ScatterContext>
}

export type ScatterDensitySourceProps = ScatterDensityMapOptions

/**
 * Places the enclosing `<Scatter>`'s objects from the app's data: one image over `bounds`, or raster `tiles` (land cover,
 * a forest mask), weighed by a channel or by class `colors`. Its weights multiply the scatter's `density` in place of the
 * procedural patches; slope and elevation still apply. A new map is made when the options change. Each source makes its
 * own map: for several scatters on the same data, share one `ScatterDensityMap` through their `densityMap` prop.
 *
 * ```tsx
 * <Scatter name="trees" geometry={treeGeometry}>
 *   <ScatterDensitySource tiles={{ url: 'https://example.com/landcover/{z}/{x}/{y}.png', zoom: 13 }} colors={{ '#006400': 1 }} />
 * </Scatter>
 * ```
 */
export const ScatterDensitySource = (props: ScatterDensitySourceProps) => {
  const scatter = use(ScatterContext)
  if (scatter === null) throw new Error('<ScatterDensitySource> must sit inside <Scatter>.')
  const key = JSON.stringify(props)
  // Checked here, so a mistake fails the render with the fix rather than an effect.
  validateScatterDensityMapOptions(props)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const options = useMemo(() => props, [key])
  useLayoutEffect(() => {
    const densityMap = new ScatterDensityMap(options)
    scatter.setDensityMap(densityMap)
    return () => {
      if (scatter.densityMap === densityMap) scatter.setDensityMap(null)
      densityMap.dispose()
    }
  }, [scatter, options])
  return null
}

export type ScatterFeatureSourceProps = ScatterFeatureMapOptions

/**
 * Places the enclosing `<Scatter>`'s objects inside map features picked by a MapLibre filter expression: the polygons of
 * the app's GeoJSON (`data`), or of a map style's source (`source`: vector tiles, PMTiles, GeoJSON), such as those tagged
 * `landuse=forest`. Their `weight` multiplies the scatter's `density` in place of the procedural patches; slope and
 * elevation still apply. A new map is made when the options change (`data` and `source` by identity, so keep them stable
 * with `useMemo`; a `weight` function too, and the functions of `properties`, whose names and property names count by
 * value).
 *
 * ```tsx
 * <Scatter name="trees" geometry={treeGeometry}>
 *   <ScatterFeatureSource source={{ mapStyleSource, sourceId: 'openmaptiles', sourceLayer: 'landcover' }} filter={['==', ['get', 'class'], 'wood']} />
 * </Scatter>
 * ```
 */
export const ScatterFeatureSource = ({ data, source, filter, weight, outsideWeight, properties }: ScatterFeatureSourceProps) => {
  const scatter = use(ScatterContext)
  if (scatter === null) throw new Error('<ScatterFeatureSource> must sit inside <Scatter>.')
  const options = { data, source, filter, weight, outsideWeight, properties }
  // Checked here, so a mistake fails the render with the fix rather than an effect.
  validateScatterFeatureMapOptions(options)
  const filterKey = JSON.stringify(filter ?? null)
  const propertiesKey = properties === undefined ? '' : JSON.stringify(Object.entries(properties).map(([name, property]) => [name, typeof property === 'string' ? property : identity(property)]))
  const { mapStyleSource, sourceId, sourceLayer, maximumZoom } = source ?? {}
  useLayoutEffect(() => {
    const featureMap = new ScatterFeatureMap({
      ...(data !== undefined ? { data } : {}),
      ...(mapStyleSource !== undefined ? { source: { mapStyleSource, sourceId: sourceId!, ...(sourceLayer !== undefined ? { sourceLayer } : {}), ...(maximumZoom !== undefined ? { maximumZoom } : {}) } } : {}),
      ...(filter !== undefined ? { filter } : {}),
      ...(weight !== undefined ? { weight } : {}),
      ...(outsideWeight !== undefined ? { outsideWeight } : {}),
      ...(properties !== undefined ? { properties } : {}),
    })
    scatter.setDensityMap(featureMap)
    return () => {
      if (scatter.densityMap === featureMap) scatter.setDensityMap(null)
      featureMap.dispose()
    }
    // The filter by value, the rest by identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scatter, data, mapStyleSource, sourceId, sourceLayer, maximumZoom, filterKey, weight, outsideWeight, propertiesKey])
  return null
}

/** A number per function, so that a key holds functions by identity. */
const identities = new WeakMap<object, number>()
let nextIdentity = 0
const identity = (value: object): number => {
  let id = identities.get(value)
  if (id === undefined) identities.set(value, (id = nextIdentity++))
  return id
}

export { ScatterContactShadow, ScatterGroundTint, ScatterWindSway, type ScatterContactShadowProps, type ScatterGroundTintProps, type ScatterWindSwayProps } from './ScatterParts.js'
