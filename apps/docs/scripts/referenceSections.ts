interface EntryPoint {
  /** The import path an app writes. */
  importPath: string
  /** The entry file, relative to the repository root. */
  file: string
  /** The page's file name under reference/. */
  slug: string
  title: string
  description: string
  /** One page per source folder instead of one page for the whole entry point. */
  splitByGroup?: boolean
  /** Fails the build for an export without a description, or a function, class or component without an `@example`. */
  requireDocumentation?: boolean
}

export interface Section {
  section: string
  repositoryPath: string
  entryPoints: EntryPoint[]
}

export const SECTIONS: Section[] = [
  {
    section: 'globe',
    repositoryPath: 'packages/react-three-earth',
    entryPoints: [
      {
        importPath: '@earthkit/globe/react',
        file: 'packages/react-three-earth/src/react/index.tsx',
        slug: 'react',
        title: 'React',
        description: 'Every component and hook in @earthkit/globe/react.',
      },
      {
        importPath: '@earthkit/globe',
        file: 'packages/react-three-earth/src/index.ts',
        slug: 'core',
        title: 'Core',
        description: 'Every class, function, constant and type in @earthkit/globe, the vanilla three.js API.',
        splitByGroup: true,
      },
      {
        importPath: '@earthkit/globe/nodes',
        file: 'packages/react-three-earth/src/nodes.ts',
        slug: 'nodes',
        requireDocumentation: true,
        title: 'Nodes',
        description: 'TSL nodes and node builders in @earthkit/globe/nodes.',
      },
      {
        importPath: '@earthkit/globe/rendering',
        file: 'packages/react-three-earth/src/rendering.ts',
        slug: 'rendering',
        requireDocumentation: true,
        title: 'Rendering',
        description: 'The render pipeline and its passes in @earthkit/globe/rendering.',
      },
      {
        importPath: '@earthkit/globe/plugin',
        file: 'packages/react-three-earth/src/plugin.ts',
        slug: 'plugin',
        title: 'Plugin',
        description: 'EarthPlugin and the registries, for plugin authoring, in @earthkit/globe/plugin.',
      },
      {
        importPath: '@earthkit/globe/atmosphere',
        file: 'packages/react-three-earth/src/atmosphere/index.ts',
        slug: 'atmosphere',
        requireDocumentation: true,
        title: 'Atmosphere',
        description: 'The atmosphere model, sky and ephemeris in @earthkit/globe/atmosphere.',
        splitByGroup: true,
      },
      {
        importPath: '@earthkit/globe/tiles',
        file: 'packages/react-three-earth/src/tiles/index.ts',
        slug: 'tiles',
        requireDocumentation: true,
        title: 'Tiles',
        description: 'The 3DTilesRenderer plugins and the imagery compositor in @earthkit/globe/tiles.',
        splitByGroup: true,
      },
      {
        importPath: '@earthkit/globe/vector',
        file: 'packages/react-three-earth/src/vector/index.ts',
        slug: 'vector',
        requireDocumentation: true,
        title: 'Vector',
        description: 'The map style engine in @earthkit/globe/vector.',
        splitByGroup: true,
      },
      {
        importPath: '@earthkit/globe/geodesy',
        file: 'packages/react-three-earth/src/geodesy.ts',
        slug: 'geodesy',
        requireDocumentation: true,
        title: 'Geodesy',
        description: 'Coordinates, projections and zoom helpers in @earthkit/globe/geodesy.',
      },
      {
        importPath: '@earthkit/globe/query',
        file: 'packages/react-three-earth/src/query/index.ts',
        slug: 'query',
        requireDocumentation: true,
        title: 'Query',
        description: 'Searches positions in a box, a sphere or a polygon, in @earthkit/globe/query.',
      },
    ],
  },
  {
    section: 'formats',
    repositoryPath: 'packages/formats',
    entryPoints: [
      {
        importPath: '@earthkit/formats/geojson',
        file: 'packages/formats/src/geojson.ts',
        slug: 'geojson',
        title: 'GeoJSON',
        description: 'Read and write GeoJSON and newline-delimited GeoJSON with @earthkit/formats/geojson.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/geojson-table',
        file: 'packages/formats/src/geojson-table.ts',
        slug: 'geojson-table',
        title: 'GeoJSON as a table',
        description: "Read GeoJSON files as the map's binary ShapeTable with @earthkit/formats/geojson-table.",
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/csv',
        file: 'packages/formats/src/csv.ts',
        slug: 'csv',
        title: 'CSV',
        description: 'Read and write CSV and TSV with @earthkit/formats/csv.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/csv-table',
        file: 'packages/formats/src/csv-table.ts',
        slug: 'csv-table',
        title: 'CSV as a table',
        description: "Read CSV files as the map's binary ShapeTable with @earthkit/formats/csv-table.",
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/gpx',
        file: 'packages/formats/src/gpx.ts',
        slug: 'gpx',
        title: 'GPX',
        description: 'Read and write GPX tracks, routes and waypoints with @earthkit/formats/gpx.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/gpx-table',
        file: 'packages/formats/src/gpx-table.ts',
        slug: 'gpx-table',
        title: 'GPX as a table',
        description: "Read GPX files as the map's binary ShapeTable with @earthkit/formats/gpx-table.",
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/kml',
        file: 'packages/formats/src/kml.ts',
        slug: 'kml',
        title: 'KML',
        description: 'Read and write KML and KMZ with @earthkit/formats/kml.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/kml-table',
        file: 'packages/formats/src/kml-table.ts',
        slug: 'kml-table',
        title: 'KML as a table',
        description: "Read KML files as the map's binary ShapeTable with @earthkit/formats/kml-table.",
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/flatgeobuf',
        file: 'packages/formats/src/flatgeobuf.ts',
        slug: 'flatgeobuf',
        title: 'FlatGeobuf',
        description: 'Read FlatGeobuf with @earthkit/formats/flatgeobuf.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/flatgeobuf-table',
        file: 'packages/formats/src/flatgeobuf-table.ts',
        slug: 'flatgeobuf-table',
        title: 'FlatGeobuf as a table',
        description: "Read FlatGeobuf files as the map's binary ShapeTable with @earthkit/formats/flatgeobuf-table.",
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/shapefile',
        file: 'packages/formats/src/shapefile.ts',
        slug: 'shapefile',
        title: 'Shapefile',
        description: 'Read zipped shapefiles with @earthkit/formats/shapefile.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/shapefile-table',
        file: 'packages/formats/src/shapefile-table.ts',
        slug: 'shapefile-table',
        title: 'Shapefile as a table',
        description: "Read shapefiles as the map's binary ShapeTable with @earthkit/formats/shapefile-table.",
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/geoparquet',
        file: 'packages/formats/src/geoparquet.ts',
        slug: 'geoparquet',
        title: 'GeoParquet',
        description: 'Read GeoParquet with @earthkit/formats/geoparquet.',
        requireDocumentation: true,
      },
      {
        importPath: '@earthkit/formats/geoparquet-table',
        file: 'packages/formats/src/geoparquet-table.ts',
        slug: 'geoparquet-table',
        title: 'GeoParquet as a table',
        description: "Read GeoParquet files as the map's binary ShapeTable with @earthkit/formats/geoparquet-table.",
        requireDocumentation: true,
      },
    ],
  },
  ...[
    {
      folder: 'draw',
      title: 'Draw',
      extra: [
        {
          importPath: '@earthkit/draw/geometry',
          file: 'packages/draw/src/geometry/index.ts',
          slug: 'geometry',
          title: 'Geometry',
          description: 'Mesh, transform and geometry helpers in @earthkit/draw/geometry.',
        },
      ],
    },
    { folder: 'measure', title: 'Measure' },
    { folder: 'geocoder', title: 'Geocoder' },
    { folder: 'compare', title: 'Compare' },
    { folder: 'tracks', title: 'Tracks', react: 'tsx' },
    { folder: 'data-layers', title: 'Data layers', react: 'tsx' },
    { folder: 'analysis', title: 'Analysis', react: 'tsx' },
    { folder: 'geotiff', title: 'GeoTIFF', react: 'tsx' },
    { folder: 'terrain-style', title: 'Terrain style' },
    {
      folder: 'water',
      title: 'Water',
      react: 'tsx',
      extra: [
        {
          importPath: '@earthkit/water/physics',
          file: 'packages/water/src/physics.ts',
          slug: 'physics',
          title: 'Physics',
          description: 'The spectrum, foam, caustics and optics maths in @earthkit/water/physics.',
        },
        {
          importPath: '@earthkit/water/nodes',
          file: 'packages/water/src/nodes.ts',
          slug: 'nodes',
          title: 'Nodes',
          description: 'The GPU wave field, surface and mesh in @earthkit/water/nodes.',
        },
      ],
    },
    {
      folder: 'boats',
      title: 'Boats',
      react: 'tsx',
      extra: [
        {
          importPath: '@earthkit/boats/hull',
          file: 'packages/boats/src/hull/index.ts',
          slug: 'hull',
          title: 'Hull',
          description: 'The hull model and waterline in @earthkit/boats/hull.',
        },
      ],
    },
    {
      folder: 'physics',
      title: 'Physics',
      react: 'tsx',
      extra: [
        {
          importPath: '@earthkit/physics/rapier',
          file: 'packages/physics/src/rapier.ts',
          slug: 'rapier',
          title: 'Rapier',
          description: 'The Rapier adapter in @earthkit/physics/rapier.',
        },
      ],
    },
    { folder: 'clouds', title: 'Clouds', react: 'tsx' },
    {
      folder: 'scatter',
      title: 'Scatter',
      react: 'tsx',
      extra: [
        {
          importPath: '@earthkit/scatter/placement',
          file: 'packages/scatter/src/placement/index.ts',
          slug: 'placement',
          title: 'Placement',
          description: 'The seeded placement hierarchy and worker task in @earthkit/scatter/placement.',
        },
        {
          importPath: '@earthkit/scatter/grass',
          file: 'packages/scatter/src/grass/index.ts',
          slug: 'grass',
          title: 'Grass',
          description: 'The grass plugin and its settings in @earthkit/scatter/grass.',
        },
      ],
    },
    {
      folder: 'weather',
      title: 'Weather',
      extra: [
        {
          importPath: '@earthkit/weather/effects',
          file: 'packages/weather/src/effects/index.ts',
          slug: 'effects',
          title: 'Effects',
          description: 'The rain and snow, lightning and lens droplet screen effects in @earthkit/weather/effects.',
        },
        {
          importPath: '@earthkit/weather/effects/react',
          file: 'packages/weather/src/effects/react.tsx',
          slug: 'effects-react',
          title: 'Effects (React)',
          description: "The weather effects' components in @earthkit/weather/effects/react.",
        },
      ],
    },
    { folder: 'controls', title: 'Controls' },
    { folder: 'postprocessing', title: 'Postprocessing', react: 'tsx' },
    { folder: 'stars', title: 'Stars', react: 'tsx' },
    { folder: 'moon', title: 'Moon', react: 'tsx' },
  ].map(({ folder, title, react = 'ts', extra = [] }: { folder: string; title: string; react?: string; extra?: Section['entryPoints'] }): Section => ({
    section: folder,
    repositoryPath: `packages/${folder}`,
    entryPoints: [
      {
        importPath: `@earthkit/${folder}/react`,
        file: `packages/${folder}/src/react/index.${react}`,
        slug: 'react',
        title: 'React',
        description: `Every component and hook in @earthkit/${folder}/react.`,
      },
      {
        importPath: `@earthkit/${folder}`,
        file: `packages/${folder}/src/index.ts`,
        slug: 'core',
        title,
        description: `Every class, function, constant and type in @earthkit/${folder}.`,
      },
      ...extra,
    ],
  })),
]
