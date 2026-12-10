// Typechecks every fenced @example in the JSDoc of the packages' exported source against that source, so an
// example that names a renamed export or a wrong prop fails CI like a skill example does.
// Usage: node scripts/check-examples.mjs [package directory name ...]   (default: every package)
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const packagesDirectory = join(root, 'packages')
const requested = new Set(process.argv.slice(2))
const typescriptCommand = createRequire(join(packagesDirectory, 'react-three-earth', 'package.json')).resolve('typescript/bin/tsc')

// The @example blocks checked are those of the files the JSDoc lint rules cover: the override in .oxlintrc.json that loads eslint-plugin-jsdoc
const expandBraces = (pattern) => {
  const match = pattern.match(/\{([^{}]*)\}/)
  return match ? match[1].split(',').flatMap((option) => expandBraces(pattern.replace(match[0], option))) : [pattern]
}
const globToRegExp = (glob) =>
  new RegExp(`^${glob.replaceAll('.', '\\.').replaceAll('**/', '\u0000').replaceAll('*', '[^/]*').replaceAll('\u0000', '(?:.*/)?')}$`)
// JSONC: comments outside strings and trailing commas
const stripJsonComments = (text) =>
  text
    .replaceAll(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match, string) => string ?? '')
    .replaceAll(/,(\s*[\]}])/g, '$1')
const configuration = JSON.parse(stripJsonComments(readFileSync(join(root, '.oxlintrc.json'), 'utf8')))
const checkedPatterns = configuration.overrides
  .filter((override) => override.jsPlugins)
  .flatMap((override) => override.files.flatMap(expandBraces))
  .map(globToRegExp)
const isChecked = (file) => checkedPatterns.some((pattern) => pattern.test(relative(root, file).replaceAll('\\', '/')))

const walk = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.') ? [] : walk(path)
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })

// "@earthkit/globe/react" -> packages/react-three-earth/src/react/index.tsx, from each package's exports map
const pathAliases = {}
for (const name of readdirSync(packagesDirectory)) {
  const manifestPath = join(packagesDirectory, name, 'package.json')
  if (!existsSync(manifestPath)) continue
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
    const distribution = typeof target === 'string' ? target : target?.default
    const stem = distribution?.match(/^\.\/dist\/(.+)\.js$/)?.[1]
    if (!stem) continue
    const candidates = [`src/${stem}.ts`, `src/${stem}.tsx`, `src/${stem}/index.ts`, `src/${stem}/index.tsx`]
    const source = candidates.find((candidate) => existsSync(join(packagesDirectory, name, candidate)))
    if (source) pathAliases[subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`] = [join(packagesDirectory, name, source)]
  }
}

let failures = 0
let total = 0
for (const name of readdirSync(packagesDirectory)) {
  if (requested.size > 0 && !requested.has(name)) continue
  const sourceDirectory = join(packagesDirectory, name, 'src')
  if (!existsSync(sourceDirectory)) continue
  const outputDirectory = join(packagesDirectory, name, '.examples')
  rmSync(outputDirectory, { recursive: true, force: true })
  let count = 0
  const files = walk(sourceDirectory).filter(isChecked)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    // Only comments at column 0 (an export's own), not the members' one-line @example tags
    for (const comment of text.matchAll(/^\/\*\*[\s\S]*?\*\//gm)) {
      const body = comment[0].split('\n').map((line) => line.replace(/^\s*\/?\*{1,2}\/?\s?/, '')).join('\n')
      const example = body.split(/^@example\b/m).slice(1)
      for (const section of example) {
        // The tag ends at the next tag line outside a fence
        const fenced = section.match(/^\s*```[\s\S]*?^\s*```/m)
        const tail = fenced ? section.slice(fenced.index + fenced[0].length) : section
        const end = (fenced ? fenced.index + fenced[0].length : 0) + Math.max(0, tail.search(/^@\w/m) < 0 ? tail.length : tail.search(/^@\w/m))
        const code = section.slice(0, end).trim()
        // A fenced block, or the whole tag when the code is not fenced
        const fence = code.match(/```(\w*)([^\n]*)\n([\s\S]*?)```/) ?? ['', '', '', code]
        if (fence[1] === 'sh' || fence[2].includes('no-check')) continue
        const line = text.slice(0, comment.index).split('\n').length
        mkdirSync(outputDirectory, { recursive: true })
        const generated = join(outputDirectory, `${relative(sourceDirectory, file).replaceAll('/', '__')}.L${line}.${count++}.tsx`)
        writeFileSync(generated, `// ${relative(root, file)}:${line}\n${fence[3]}\nexport {}\n`)
      }
    }
  }
  if (count === 0) continue
  total += count
  writeFileSync(
    join(outputDirectory, 'tsconfig.json'),
    JSON.stringify({ extends: '../../../tsconfig.base.json', compilerOptions: { paths: pathAliases, types: [] }, include: ['*.tsx'] }),
  )
  const result = spawnSync(process.execPath, [typescriptCommand, '-p', outputDirectory], { encoding: 'utf8' })
  rmSync(outputDirectory, { recursive: true, force: true })
  if (result.status !== 0) {
    failures += 1
    console.error(`${name}: @example blocks do not typecheck\n${result.stdout}${result.stderr}`)
  } else console.log(`${name}: ${count} @example blocks typecheck`)
}
if (total === 0) {
  console.error('No @example blocks found: check the jsPlugins override of .oxlintrc.json and the package names given.')
  process.exit(1)
}
process.exit(failures > 0 ? 1 : 0)
