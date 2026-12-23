import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { defineConfig } from 'vitest/config'
import type { TestProjectConfiguration, ViteUserConfig } from 'vitest/config'

import { earthkitAliases } from './packages/vitest.aliases.ts'

// `pnpm test`: every package's unit tests in one run, a third of the time of one run per package. Test files share their
// worker's modules (`isolate: false`), so three.js and the library load once per worker, not once per file.

const listTests = (folder: string): string[] => {
  const directory = `packages/${folder}/test`

  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.test\.tsx?$/.test(file))
    .map(file => `${directory}/${file.replaceAll('\\', '/')}`)
}

/** A file that replaces a module for the whole worker, or measures its memory, needs a process of its own. */
const needsIsolation = (file: string): boolean => /\bvi\.(?:mock|doMock|resetModules)\(|expectNoAllocations/.test(readFileSync(file, 'utf8'))

const folders = readdirSync('packages').filter(folder => existsSync(`packages/${folder}/vitest.config.ts`))
const packages = await Promise.all(
  folders.map(async folder => {
    const { default: config } = (await import(pathToFileURL(`packages/${folder}/vitest.config.ts`).href)) as { default: ViteUserConfig }

    return { tests: listTests(folder), environment: config.test?.environment ?? 'node' }
  }),
)
const isolated = packages.flatMap(({ tests }) => tests).filter(file => needsIsolation(file))

const createProject = (name: string, environment: 'node' | 'happy-dom'): TestProjectConfiguration => ({
  extends: true,
  test: {
    name,
    environment,
    include: packages.filter(entry => entry.environment === environment).flatMap(({ tests }) => tests),
    exclude: isolated,
    isolate: false,
  },
})

export default defineConfig({
  resolve: { alias: earthkitAliases() },
  test: {
    projects: [
      createProject('node', 'node'),
      createProject('happy-dom', 'happy-dom'),
      { extends: true, test: { name: 'isolated', environment: 'node', include: isolated, execArgv: ['--expose-gc'] } },
    ],
  },
})
