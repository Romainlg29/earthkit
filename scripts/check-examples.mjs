// Typechecks the `@example` blocks in the JSDoc of the given packages' source, so a renamed export fails here.
// Usage: node scripts/check-examples.mjs [packages/draw …]. Without arguments it checks every package whose
// package.json sets `"earthkit": { "checkExamples": true }`, so a package opts in from its own manifest.
// Each example is compiled as its own module. Imports of the package's own names, `@earthkit/globe`, `react` and
// `@react-three/fiber` are added for the names an example uses, so examples stay short. Names an app owns (`earth`,
// `camera`, …) come from example-globals.d.ts.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const globals = join(root, 'scripts/example-globals.d.ts')

const sourceFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })

const stripDocument = (block) =>
  block
    .split('\n')
    .map((line) => line.replace(/^\s*\/?\*{1,2}\/?\s?/, ''))
    .join('\n')

/** The code of every `@example` tag in a file, with the line it starts on. */
const examplesOf = (file) => {
  const text = readFileSync(file, 'utf8')
  const found = []
  for (const match of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    const body = stripDocument(match[0]).replace(/\*\/\s*$/, '')
    const line = text.slice(0, match.index).split('\n').length
    for (const part of body.split(/^@example/m).slice(1)) {
      const code = part.split(/^@\w/m)[0].replace(/^\s*```\w*\n?/, '').replace(/```\s*$/, '').trim()
      if (code) found.push({ file, line, code })
    }
  }
  return found
}

/** The module specifiers an example may use names from, in the order a clash is settled. */
const moduleNames = (packageDirectory, paths) => {
  const manifest = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
  const own = Object.keys(manifest.exports)
    .filter((key) => key !== './package.json')
    .map((key) => (key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`))
  return [...own, ...Object.keys(paths), '@react-three/fiber', 'react', 'three', 'geojson']
}

const ownPaths = (packageDirectory) => {
  const manifest = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
  const paths = {}
  for (const key of Object.keys(manifest.exports)) {
    if (key === './package.json') continue
    const name = key === '.' ? 'index' : key.slice(2)
    const candidates = [`src/${name}/index.ts`, `src/${name}.ts`, `src/${name}/index.tsx`, `src/${name}.tsx`]
    paths[key === '.' ? manifest.name : `${manifest.name}/${name}`] = [join(packageDirectory, candidates.find((c) => existsSync(join(packageDirectory, c))) ?? candidates[0])]
  }
  return paths
}

/** Which module exports each name, from a probe file the compiler reads. */
const exportsByModule = (ts, packageDirectory, modules, options) => {
  const probe = join(packageDirectory, 'node_modules/.cache/examples/probe.ts')
  writeFileSync(probe, modules.map((name, index) => `import * as m${index} from '${name}'\nexport { m${index} }`).join('\n'))
  const program = ts.createProgram([probe], options)
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(probe)
  const table = new Map()
  const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(source))
  modules.forEach((name, index) => {
    const namespace = exported.find((symbol) => symbol.name === `m${index}`)
    if (!namespace) return
    const target = checker.getAliasedSymbol(namespace)
    for (const symbol of checker.getExportsOfModule(target)) {
      const resolved = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
      table.set(symbol.name, [...(table.get(symbol.name) ?? []), { module: name, typeOnly: !(resolved.flags & ts.SymbolFlags.Value) }])
    }
  })
  rmSync(probe)
  return table
}

const withImports = (code, table) => {
  const declared = new Set([...code.matchAll(/\b(?:const|let|var|function|class|type|interface|enum)\s+([\w$]+)/g)].map((m) => m[1]))
  for (const match of code.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}/g)) for (const name of match[1].split(',')) declared.add(name.replace(/^\s*type\s+/, '').trim().split(/\s+as\s+/).at(-1))
  const wanted = new Map()
  for (const [name] of code.replaceAll('...', '   ').matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) {
    const choices = table.get(name) ?? []
    const jsx = new RegExp(`</?${name}[\\s/>]`).test(code)
    const entry = choices.find((choice) => choice.module.endsWith('/react') === jsx && !choice.typeOnly) ?? choices.find((choice) => !choice.typeOnly) ?? choices[0]
    if (entry && !declared.has(name)) wanted.set(entry.module, [...(wanted.get(entry.module) ?? []), entry.typeOnly ? `type ${name}` : name])
  }
  const lines = [...wanted].map(([module, names]) => `import { ${[...new Set(names)].join(', ')} } from '${module}'`)
  return `${lines.join('\n')}\n${code}\nexport {}\n`
}

let failed = false
const optedIn = () =>
  readdirSync(join(root, 'packages'))
    .filter((name) => {
      const manifest = join(root, 'packages', name, 'package.json')
      return existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).earthkit?.checkExamples === true
    })
    .map((name) => `packages/${name}`)

for (const argument of process.argv.length > 2 ? process.argv.slice(2) : optedIn()) {
  const packageDirectory = resolve(root, argument)
  const out = join(packageDirectory, 'node_modules/.cache/examples')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const compiler = createRequire(join(packageDirectory, 'package.json')).resolve('typescript/bin/tsc')
  const base = JSON.parse(execFileSync(process.execPath, [compiler, '-p', join(packageDirectory, 'tsconfig.json'), '--showConfig'], { cwd: packageDirectory, encoding: 'utf8' }))
  const inherited = Object.fromEntries(Object.entries(base.compilerOptions.paths ?? {}).map(([name, targets]) => [name, targets.map((target) => resolve(packageDirectory, target))]))
  const paths = { ...inherited, ...ownPaths(packageDirectory) }
  const requireFromPackage = createRequire(join(packageDirectory, 'package.json'))
  const ts = requireFromPackage('typescript')
  const probeOptions = { ...ts.convertCompilerOptionsFromJson({ ...base.compilerOptions, paths }, packageDirectory).options, noEmit: true }
  const table = exportsByModule(ts, packageDirectory, moduleNames(packageDirectory, paths), probeOptions)
  const files = [globals]
  const origins = new Map()
  const examples = sourceFiles(join(packageDirectory, 'src')).flatMap(examplesOf)
  examples.forEach((example, index) => {
    const path = join(out, `example-${index}.tsx`)
    writeFileSync(path, withImports(example.code, table))
    files.push(path)
    origins.set(path, `${relative(root, example.file)}:${example.line}`)
  })
  const configuration = join(packageDirectory, 'tsconfig.examples.json')
  writeFileSync(configuration, JSON.stringify({ extends: './tsconfig.json', compilerOptions: { paths }, include: [], files }))
  try {
    execFileSync(process.execPath, [compiler, '-p', configuration], { cwd: packageDirectory, encoding: 'utf8', stdio: 'pipe' })
    console.log(`${argument}: ${examples.length} examples typecheck`)
  } catch (error) {
    failed = true
    let report = String(error.stdout)
    for (const [path, origin] of origins) report = report.replaceAll(relative(packageDirectory, path), `${origin} (example)`)
    console.error(`${argument}:\n${report}`)
  } finally {
    rmSync(configuration, { force: true })
  }
}
process.exit(failed ? 1 : 0)
