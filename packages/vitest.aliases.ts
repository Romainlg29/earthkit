import { fileURLToPath } from 'node:url'

/** Every workspace package's entry points by folder, with the file each import path resolves to under `src/`. */
const ENTRIES: Record<string, Record<string, string>> = {
  'react-three-earth': {
    '@earthkit/globe': 'index.ts',
    '@earthkit/globe/react': 'react/index.tsx',
    '@earthkit/globe/nodes': 'nodes.ts',
    '@earthkit/globe/rendering': 'rendering.ts',
    '@earthkit/globe/plugin': 'plugin.ts',
    '@earthkit/globe/atmosphere': 'atmosphere/index.ts',
    '@earthkit/globe/tiles': 'tiles/index.ts',
    '@earthkit/globe/vector': 'vector/index.ts',
    '@earthkit/globe/geodesy': 'geodesy.ts',
    '@earthkit/globe/query': 'query/index.ts',
  },
  water: {
    '@earthkit/water': 'index.ts',
    '@earthkit/water/react': 'react/index.tsx',
    '@earthkit/water/physics': 'physics.ts',
    '@earthkit/water/nodes': 'nodes.ts',
  },
  draw: { '@earthkit/draw': 'index.ts', '@earthkit/draw/react': 'react/index.ts', '@earthkit/draw/geometry': 'geometry/index.ts' },
  boats: { '@earthkit/boats': 'index.ts', '@earthkit/boats/react': 'react/index.tsx', '@earthkit/boats/hull': 'hull/index.ts' },
  physics: {
    '@earthkit/physics': 'index.ts',
    '@earthkit/physics/react': 'react/index.tsx',
    '@earthkit/physics/rapier': 'rapier.ts',
  },
  scatter: {
    '@earthkit/scatter': 'index.ts',
    '@earthkit/scatter/react': 'react/index.tsx',
    '@earthkit/scatter/placement': 'placement/index.ts',
    '@earthkit/scatter/grass': 'grass/index.ts',
  },
  clouds: { '@earthkit/clouds': 'index.ts', '@earthkit/clouds/react': 'react/index.tsx' },
  postprocessing: { '@earthkit/postprocessing': 'index.ts', '@earthkit/postprocessing/react': 'react/index.tsx' },
  stars: { '@earthkit/stars': 'index.ts', '@earthkit/stars/react': 'react/index.tsx' },
  moon: { '@earthkit/moon': 'index.ts', '@earthkit/moon/react': 'react/index.tsx' },
}

/**
 * Vitest aliases that run the tests on the workspace packages' source, so no test loads a build (CI tests before it builds).
 * @example
 * export default defineConfig({ resolve: { alias: earthkitAliases() } })
 */
export const earthkitAliases = (): { find: RegExp; replacement: string }[] => {
  return Object.entries(ENTRIES).flatMap(([folder, entries]) =>
    Object.entries(entries).map(([importPath, file]) => ({
      find: new RegExp(`^${importPath.replaceAll(/[/@-]/g, '\\$&')}$`),
      replacement: fileURLToPath(new URL(`./${folder}/src/${file}`, import.meta.url)),
    })),
  )
}
