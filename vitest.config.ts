import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { defineConfig } from 'vitest/config'
import type { TestProjectConfiguration, ViteUserConfig } from 'vitest/config'

import { earthkitAliases } from './packages/vitest.aliases.ts'

// `pnpm test`: every package's unit tests in one run, a third of the time of one run per package. Test files share their
// worker's modules (`isolate: false`), so three.js and the library load once per worker, not once per file.

const listTests = (folder: string): string[] =>
  ['src', 'test']
    .map(name => `packages/${folder}/${name}`)
    .filter(directory => existsSync(directory))
    .flatMap(directory =>
      readdirSync(directory, { recursive: true, encoding: 'utf8' })
        .filter(file => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))
        .map(file => `${directory}/${file.replaceAll('\\', '/')}`),
    )

/** A file that replaces a module for the whole worker, or measures its memory, needs a process of its own. */
const needsIsolation = (file: string): boolean => /\bvi\.(?:mock|doMock|resetModules)\b|expectNoAllocations/.test(readFileSync(file, 'utf8'))

const readEnvironment = async (folder: string): Promise<string> => {
  const path = `packages/${folder}/vitest.config.ts`

  if (!existsSync(path)) return 'node'

  const { default: config } = (await import(pathToFileURL(path).href)) as { default: ViteUserConfig }
  const { environment = 'node', execArgv: _exposesGarbageCollector, ...others } = config.test ?? {}

  if (Object.keys(others).length > 0) {
    throw new Error(`The root vitest.config.ts does not apply ${Object.keys(others).join(', ')} from ${path}: add it there too.`)
  }

  return String(environment)
}

const tests = (
  await Promise.all(
    readdirSync('packages')
      .filter(folder => existsSync(`packages/${folder}/package.json`))
      .map(async folder => {
        const environment = await readEnvironment(folder)

        return listTests(folder).map(file => ({ file, environment, isolated: needsIsolation(file) }))
      }),
  )
).flat()

const createProject = (environment: 'node' | 'happy-dom', isolated: boolean): TestProjectConfiguration => ({
  extends: true,
  test: {
    name: isolated ? `${environment} isolated` : environment,
    environment,
    include: tests.filter(entry => entry.environment === environment && entry.isolated === isolated).map(({ file }) => file),
    isolate: isolated,
    execArgv: ['--expose-gc'],
  },
})

export default defineConfig({
  resolve: { alias: earthkitAliases() },
  test: {
    projects: [createProject('node', false), createProject('happy-dom', false), createProject('node', true), createProject('happy-dom', true)],
  },
})
