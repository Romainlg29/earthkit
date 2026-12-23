// Typechecks every `@example` block in a package's JSDoc against the workspace source (`pnpm check:examples`, run from a
// package). The block is the code, with or without a fence, and imports what it uses; `earth` is declared unless it declares its own.
// `// no-check` as the first line (or a `no-check` fence) skips a block; only the first fence of a tag is checked.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const packageDirectory = process.cwd()
const workspaceDirectory = resolve(packageDirectory, '../..')
const require = createRequire(join(packageDirectory, 'package.json'))
const ts = require('typescript')
// TypeScript 7 checks several times faster, and 6 still parses the comments: 7 has a different compiler API
const compiler = join(workspaceDirectory, 'node_modules/@typescript/native/bin/tsc')

/** Maps each `@earthkit/<name>[/subpath]` import to its source file, from the packages' `exports`. */
const sourceCandidates = (packageName, key) => {
  const base = join(workspaceDirectory, 'packages', packageName === 'globe' ? 'react-three-earth' : packageName, 'src')
  const name = key === '.' ? 'index' : key.slice(2)
  const candidates = [`${name}.ts`, `${name}.tsx`, `${name}/index.ts`, `${name}/index.tsx`]

  if (name === 'react') candidates.unshift('react/index.tsx', 'react/index.ts')

  if (name.endsWith('/react')) candidates.unshift(`${name}.tsx`)

  return candidates.map(candidate => join(base, candidate))
}
const paths = new Map()

for (const entry of readdirSync(join(workspaceDirectory, 'packages'))) {
  const manifestPath = join(workspaceDirectory, 'packages', entry, 'package.json')

  if (!existsSync(manifestPath)) continue

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

  for (const key of Object.keys(manifest.exports ?? {})) {
    if (key === './package.json' || /\.(gz|json)$/.test(key)) continue

    const source = sourceCandidates(manifest.name.split('/')[1], key).find(candidate => existsSync(candidate))

    if (source !== undefined) paths.set(key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`, [source])
  }
}

// Only the files the JSDoc lint rules cover (the jsPlugins override of .oxlintrc.json) are checked: the documentation PRs add their files there
const expandBraces = pattern => {
  const match = pattern.match(/\{([^{}]*)\}/)

  return match ? match[1].split(',').flatMap(option => expandBraces(pattern.replace(match[0], option))) : [pattern]
}
const globToRegExp = glob =>
  new RegExp(
    `^${glob.replaceAll('.', '\\.').replaceAll('**/', '\u0000').replaceAll('*', '[^/]*').replaceAll('\u0000', '(?:.*/)?')}$`.replaceAll('[^/]*[^/]*', '.*'),
  )
const stripJsonComments = text =>
  text.replaceAll(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, string) => string ?? '').replaceAll(/,(\s*[\]}])/g, '$1')
const configuration = JSON.parse(stripJsonComments(readFileSync(join(workspaceDirectory, '.oxlintrc.json'), 'utf8')))
const checkedPatterns = configuration.overrides
  .filter(override => override.jsPlugins)
  .flatMap(override => override.files.flatMap(pattern => expandBraces(pattern)))
  .map(glob => globToRegExp(glob))
const isChecked = file => checkedPatterns.some(pattern => pattern.test(relative(workspaceDirectory, file).replaceAll('\\', '/')))

const sourceFiles = []
const walk = directory => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) walk(path)
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') && isChecked(path)) sourceFiles.push(path)
  }
}

walk(join(packageDirectory, 'src'))

const examplesDirectory = join(packageDirectory, '.examples')

rmSync(examplesDirectory, { recursive: true, force: true })
mkdirSync(examplesDirectory)

const origins = new Map()
const seen = new Set()
let count = 0

const collectExamples = file => {
  const sourceFile = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const visit = node => {
    for (const tag of ts.getJSDocTags(node)) {
      if (tag.tagName.text !== 'example' || seen.has(`${file}:${tag.pos}`)) continue

      seen.add(`${file}:${tag.pos}`)

      // A member's own tag is a one-line fragment (`@example <Imagery screenClip={…} />`): only an export's comment, at column 0, is a whole example
      if (sourceFile.getLineAndCharacterOfPosition(tag.parent.getStart()).character !== 0) continue

      const comment = typeof tag.comment === 'string' ? tag.comment : (tag.comment ?? []).map(part => part.text).join('')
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

for (const file of sourceFiles) collectExamples(file)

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
    compilerOptions: { paths: Object.fromEntries(paths), noUnusedLocals: false },
    include: ['./*.tsx'],
  }),
)

const tsc = spawnSync(process.execPath, [compiler, '--noEmit', '-p', configPath], { encoding: 'utf8' })
const output = (tsc.stdout + tsc.stderr).replaceAll(/example\d+\.tsx/g, name => `${name} (${origins.get(name)})`)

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
