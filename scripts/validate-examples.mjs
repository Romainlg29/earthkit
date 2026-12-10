// Typechecks every fenced `ts` or `tsx` block of an `@example` in the packages' JSDoc against the source, as
// `validate:skills` does for the skills. Each block is written as a module under the package's `.jsdoc-examples/`
// folder (git-ignored) and checked with the package's own compiler options and path aliases. A block that cannot
// compile alone is marked `no-check` on its fence. Pass package folder names to check only those.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packagesRoot = join(root, 'packages')
const only = new Set(process.argv.slice(2))
const outputFolder = '.jsdoc-examples'

const walk = (folder, files = []) => {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name)
    if (name === 'node_modules' || name === 'dist' || name === outputFolder) continue
    if (statSync(path).isDirectory()) walk(path, files)
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) files.push(path)
  }
  return files
}

/** Every package's `paths`, made absolute, so an example imports another package as an app would. */
const collectPaths = () => {
  const paths = {}
  for (const name of readdirSync(packagesRoot)) {
    const file = join(packagesRoot, name, 'tsconfig.json')
    if (!existsSync(file)) continue
    const mapping = JSON.parse(readFileSync(file, 'utf8')).compilerOptions?.paths ?? {}
    for (const [alias, targets] of Object.entries(mapping)) {
      paths[alias] = targets.map((target) => resolve(packagesRoot, name, target))
    }
  }
  return paths
}

const blocksOf = (source) => {
  const blocks = []
  for (const comment of source.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    const text = comment[0]
      .split('\n')
      .map((line) => line.replace(/^\s*\/?\*+\/?\s?/, ''))
      .join('\n')
    for (const example of text.split(/^@example/m).slice(1)) {
      const body = example.split(/^@(?!example)\w/m)[0]
      for (const fence of body.matchAll(/```(tsx?|typescript)([^\n]*)\n([\s\S]*?)```/g)) {
        if (!fence[2].includes('no-check')) {
          blocks.push({ code: fence[3], extension: fence[1] === 'tsx' ? 'tsx' : 'ts', line: source.slice(0, comment.index).split('\n').length })
        }
      }
    }
  }
  return blocks
}

const paths = collectPaths()
let failed = 0
let checked = 0
for (const name of readdirSync(packagesRoot)) {
  if (only.size > 0 && !only.has(name)) continue
  const folder = join(packagesRoot, name)
  const source = join(folder, 'src')
  if (!existsSync(source)) continue
  const output = join(folder, outputFolder)
  rmSync(output, { recursive: true, force: true })
  const origins = new Map()
  for (const file of walk(source)) {
    blocksOf(readFileSync(file, 'utf8')).forEach((block, index) => {
      const key = `${relative(source, file).replaceAll(/[\\/]/g, '_')}-${index}.${block.extension}`
      mkdirSync(output, { recursive: true })
      writeFileSync(join(output, key), `${block.code}\nexport {}\n`)
      origins.set(key, `${relative(root, file)}:${block.line}`)
    })
  }
  if (origins.size === 0) continue
  checked += origins.size
  const options = { extends: '../tsconfig.json', compilerOptions: { paths, rootDir: '..', noEmit: true }, files: [...origins.keys()] }
  writeFileSync(join(output, 'tsconfig.json'), JSON.stringify(options))
  const result = spawnSync(process.execPath, [join(folder, 'node_modules/typescript/bin/tsc'), '-p', join(output, 'tsconfig.json'), '--pretty', 'false'], { encoding: 'utf8', cwd: folder })
  const problems = (result.stdout + result.stderr).split('\n').filter((line) => line.includes('error TS'))
  for (const problem of problems) {
    const key = [...origins.keys()].find((candidate) => problem.includes(`${outputFolder}/${candidate}`))
    console.error(`${key ? origins.get(key) : name}: ${problem.replace(/^.*?\.jsdoc-examples\//, `${outputFolder}/`)}`)
  }
  failed += problems.length
  rmSync(output, { recursive: true, force: true })
}
if (failed > 0) {
  console.error(`${failed} error(s) in @example blocks. Fix the example, or mark its fence \`no-check\` when it cannot compile alone.`)
  process.exit(1)
}
console.log(`${checked} @example block(s) typecheck.`)
