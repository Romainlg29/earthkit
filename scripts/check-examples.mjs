// Typechecks every `@example` block in a package's JSDoc against the workspace source, so a documented example cannot
// drift from the API. Run from a package directory (`pnpm check:examples`). The block is the code, with or without a
// fence; it imports what it uses. `earth` (an `Earth`) is declared for it unless the block declares its own. Only the first fence of a tag is checked. A block whose
// first line is `// no-check` (or a fence marked `no-check`) is skipped.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const packageDirectory = process.cwd()
const workspaceDirectory = resolve(packageDirectory, '../..')
const require = createRequire(join(packageDirectory, 'package.json'))
const ts = require('typescript')

/** Maps each `@earthkit/<name>[/subpath]` import to its source file, from the packages' `exports`. */
const sourceCandidates = (packageName, key) => {
  const base = join(workspaceDirectory, 'packages', packageName === 'globe' ? 'react-three-earth' : packageName, 'src')
  const name = key === '.' ? 'index' : key.slice(2)
  const candidates = [`${name}.ts`, `${name}.tsx`, `${name}/index.ts`, `${name}/index.tsx`]

  if (name === 'react') candidates.unshift('react/index.tsx', 'react/index.ts')
  if (name.endsWith('/react')) candidates.unshift(`${name}.tsx`)

  return candidates.map((candidate) => join(base, candidate))
}
const paths = {}

for (const entry of readdirSync(join(workspaceDirectory, 'packages'))) {
  const manifestPath = join(workspaceDirectory, 'packages', entry, 'package.json')

  if (!existsSync(manifestPath)) continue

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

  for (const key of Object.keys(manifest.exports ?? {})) {
    if (key === './package.json' || /\.(gz|json)$/.test(key)) continue

    const source = sourceCandidates(manifest.name.split('/')[1], key).find((candidate) => existsSync(candidate))

    if (source !== undefined) paths[key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`] = [source]
  }
}

const sourceFiles = []
const walk = (directory) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) walk(path)
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) sourceFiles.push(path)
  }
}

walk(join(packageDirectory, 'src'))

const examplesDirectory = join(packageDirectory, '.examples')

rmSync(examplesDirectory, { recursive: true, force: true })
mkdirSync(examplesDirectory)

const origins = new Map()
const seen = new Set()
let count = 0

for (const file of sourceFiles) {
  const sourceFile = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const visit = (node) => {
    for (const tag of ts.getJSDocTags(node)) {
      if (tag.tagName.text !== 'example' || seen.has(`${file}:${tag.pos}`)) continue

      seen.add(`${file}:${tag.pos}`)

      const comment = typeof tag.comment === 'string' ? tag.comment : (tag.comment ?? []).map((part) => part.text).join('')
      const fence = /```([^\n]*)\n([\s\S]*?)```/.exec(comment)
      const code = (fence === null ? comment : fence[2]).trim()

      if (code === '' || code.startsWith('// no-check') || fence?.[1].includes('no-check')) continue

      const name = `example${count++}.tsx`
      const earthPrelude = /\b(const|let|var|function|class)\s+earth\b/.test(code)
        ? ''
        : "import type { Earth as ExampleEarth } from '@earthkit/globe'\ndeclare const earth: ExampleEarth\n"

      writeFileSync(join(examplesDirectory, name), `${earthPrelude}${code}\nexport {}\n`)
      origins.set(name, `${relative(workspaceDirectory, file)}:${sourceFile.getLineAndCharacterOfPosition(tag.getStart()).line + 1}`)
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
}

if (count === 0) {
  rmSync(examplesDirectory, { recursive: true, force: true })
  console.log('No @example blocks found.')
  process.exit(0)
}

const configPath = join(examplesDirectory, 'tsconfig.json')

writeFileSync(
  configPath,
  JSON.stringify({
    extends: '../tsconfig.json',
    compilerOptions: { paths, noUnusedLocals: false },
    include: ['./*.tsx'],
  }),
)

const tsc = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', configPath], { encoding: 'utf8' })
const output = (tsc.stdout + tsc.stderr).replaceAll(/example\d+\.tsx/g, (name) => `${name} (${origins.get(name)})`)

rmSync(examplesDirectory, { recursive: true, force: true })

if (tsc.error !== undefined) {
  console.error(`Could not run tsc: ${tsc.error.message}`)
  process.exit(1)
}

if (tsc.status !== 0) {
  console.error(output)
  console.error('An @example block does not typecheck. Fix it, or mark its fence `ts no-check` if it cannot compile on its own.')
  process.exit(1)
}

console.log(`${count} @example blocks typecheck.`)
