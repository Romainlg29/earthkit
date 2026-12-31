import type { CoordinateSystem, FeatureProjection } from './coordinateSystem.js'

/** How an app converts a file's coordinates: a converter, or a function that makes one for the file's system. */
export type ProjectionOption = FeatureProjection | ((system: CoordinateSystem) => FeatureProjection)

/** Whether the app's projection applies to every file, or only to the systems that are not built in.
 * @internal */
export type Projects = 'every' | 'foreign'

/** @internal */
export const projectsOf = (projection: ProjectionOption | undefined): Projects | undefined => {
  if (projection === undefined) return undefined

  return typeof projection === 'function' ? 'foreign' : 'every'
}

/** The error for a system that needs the app's projection.
 * @internal */
export const notBuiltIn = ({ name }: CoordinateSystem): Error =>
  new Error(
    `The coordinate system "${name}" is not built in. Pass projection, such as \`({ definition }) => proj4(definition)\`, or reproject the file with ogr2ogr -t_srs EPSG:4326.`,
  )

/** Converts x, y pairs in place.
 * @internal */
export type Project = (xy: Float64Array<ArrayBuffer>, system: CoordinateSystem) => Promise<Float64Array<ArrayBuffer>>

/** The page's side: a pair the converter cannot place becomes NaN.
 * @internal */
export const createProject = (projection: ProjectionOption): Project => {
  const converters = new Map<CoordinateSystem['definition'], FeatureProjection>()

  return (xy, system) => {
    let converter = typeof projection === 'function' ? converters.get(system.definition) : projection

    if (converter === undefined) {
      converter = (projection as (system: CoordinateSystem) => FeatureProjection)(system)
      converters.set(system.definition, converter)
    }

    for (let index = 0; index < xy.length; index += 2) {
      const [longitude = Number.NaN, latitude = Number.NaN] = converter.inverse([xy[index]!, xy[index + 1]!])

      xy[index] = longitude
      xy[index + 1] = latitude
    }

    return Promise.resolve(xy)
  }
}
