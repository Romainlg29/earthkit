// Typechecks the documentation's examples against the workspace source, every package in one run (`pnpm check:examples`):
// each `@example` block in the JSDoc and each TypeScript or JavaScript fence of the skills. Both come to a few seconds because
// three.js and the library are read once, not once per package.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import ts from 'typescript'

const workspaceDirectory = resolve(import.meta.dirname, '..')
const packagesDirectory = join(workspaceDirectory, 'packages')
const packageFolders = readdirSync(packagesDirectory).filter(folder => existsSync(join(packagesDirectory, folder, 'package.json')))
// The comments are parsed by TypeScript 6: tsrs has no such API
const compiler = join(workspaceDirectory, 'node_modules/tsrs/bin/tsrs')

/** The source file of an entry point (`.`, `./react`), or undefined. */
const findSource = (folder, key) => {
  const name = key === '.' ? 'index' : key.slice(2)

  return [`${name}.ts`, `${name}.tsx`, `${name}/index.ts`, `${name}/index.tsx`]
    .map(candidate => join(packagesDirectory, folder, 'src', candidate))
    .find(candidate => existsSync(candidate))
}
/** Each `@earthkit/<name>[/subpath]` import and its source file, from the packages' `exports`. */
const paths = new Map()

for (const folder of packageFolders) {
  const manifest = JSON.parse(readFileSync(join(packagesDirectory, folder, 'package.json'), 'utf8'))

  for (const key of Object.keys(manifest.exports ?? {})) {
    const source = findSource(folder, key)

    if (source !== undefined) paths.set(`${manifest.name}${key.slice(1)}`, [source])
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

/** A path from the workspace's root, with slashes. */
const toRelative = path => relative(workspaceDirectory, path).replaceAll('\\', '/')

/** The files under `directory` that `accepts` takes, by path. */
const listFiles = (directory, accepts) =>
  existsSync(directory)
    ? readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => join(entry.parentPath, entry.name))
        .filter(path => accepts(path))
        .sort()
    : []

/** The examples of a file's JSDoc: `{ line, extension, code }`, the line of the code's first line in the file. */
const readSourceExamples = file => {
  const sourceFile = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const examples = new Map()
  const visit = node => {
    for (const tag of ts.getJSDocTags(node)) {
      if (tag.tagName.text !== 'example' || examples.has(tag.pos)) continue

      // A member's own tag is a one-line fragment (`@example <Imagery screenClip={…} />`): only an export's comment, at column 0, is a whole example
      if (sourceFile.getLineAndCharacterOfPosition(tag.parent.getStart()).character !== 0) continue

      const comment = typeof tag.comment === 'string' ? tag.comment : (tag.comment ?? []).map(part => part.text).join('')
      // With or without a fence; only the first fence of a tag is checked
      const fence = /```([^\n]*)\n([\s\S]*?)```/.exec(comment)
      const code = (fence === null ? comment : fence[2]).trim()

      if (code === '' || code.startsWith('// no-check') || fence?.[1].includes('no-check')) continue

      const prelude = /\b(const|let|var|function|class)\s+earth\b/.test(code)
        ? ''
        : "import type { Earth as ExampleEarth } from '@earthkit/globe'\ndeclare const earth: ExampleEarth\n"

      examples.set(tag.pos, {
        line: sourceFile.getLineAndCharacterOfPosition(tag.getStart()).line + 1,
        extension: 'tsx',
        code: `${prelude}${code}\nexport {}\n`,
      })
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)

  return [...examples.values()]
}

const EXTENSIONS = new Map([
  ['ts', 'ts'],
  ['typescript', 'ts'],
  ['tsx', 'tsx'],
  ['js', 'js'],
  ['javascript', 'js'],
  ['jsx', 'jsx'],
])

/** The code fences of a skill, except those marked `no-check`. */
const readSkillExamples = file => {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  const examples = []

  for (let start = 0; start < lines.length; start++) {
    const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[start])

    // A backtick after the opening's own is inline code, not a fence
    if (opening === null || (opening[2].startsWith('`') && opening[3].includes('`'))) continue

    const [, indent, marker, information] = opening
    const isClosing = line => /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1].startsWith(marker) === true
    let end = start + 1

    while (end < lines.length && !isClosing(lines[end])) end++

    const [language, ...properties] = information.trim().split(/\s+/)
    const extension = EXTENSIONS.get(language.toLowerCase())

    if (extension !== undefined && !properties.includes('no-check')) {
      const indentation = new RegExp(`^ {0,${indent.length}}`)

      examples.push({
        line: start + 2,
        extension,
        code: lines
          .slice(start + 1, end)
          .map(line => line.replace(indentation, ''))
          .join('\n'),
      })
    }

    start = end
  }

  return examples
}

// A skill's example is often a fragment of an app: names it does not declare, untyped parameters and JSX without its types are
// not mistakes (the codes `intent validate` leaves out too), nor is a package only the app installs
const FRAGMENT_CODES = new Set([1375, 2304, 2318, 2503, 2552, 2580, 2581, 2582, 2583, 2584, 2591, 2592, 2593, 2602, 2686, 2688, 7006, 7026, 7031, 17004, 18004])
const MISSING_MODULE_CODES = new Set([2307, 2792])
const isFragment = ({ code, message }) => FRAGMENT_CODES.has(code) || (MISSING_MODULE_CODES.has(code) && !message.includes("'@earthkit/"))

const kinds = [
  {
    name: 'source',
    label: '@example blocks',
    listFiles: folder => listFiles(join(packagesDirectory, folder, 'src'), path => /(?<!\.d)\.tsx?$/.test(path) && isChecked(path)),
    readExamples: readSourceExamples,
    compilerOptions: {},
    isIgnored: () => false,
    // The error's own line is in the example: the tag's is the one to open
    lineOf: example => example.line,
  },
  {
    name: 'skills',
    label: 'skill examples',
    listFiles: folder => listFiles(join(packagesDirectory, folder, 'skills'), path => path.endsWith('.md')),
    readExamples: readSkillExamples,
    compilerOptions: {
      strict: false,
      strictNullChecks: true,
      noUncheckedIndexedAccess: false,
      noImplicitOverride: false,
      isolatedModules: false,
      verbatimModuleSyntax: false,
      allowJs: true,
      checkJs: true,
      target: 'ESNext',
      lib: ['ESNext', 'DOM'],
      moduleDetection: 'force',
      jsx: 'preserve',
      types: [],
    },
    isIgnored: isFragment,
    lineOf: (example, line) => example.line + line - 1,
  },
]

/** Runs the compiler on a configuration and returns what it printed. */
const runCompiler = configurationPath =>
  new Promise((settle, fail) => {
    const child = spawn(process.execPath, [compiler, '--noEmit', '--pretty', 'false', '-p', configurationPath], { cwd: workspaceDirectory })
    let output = ''
    const collect = text => (output += text)

    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    child.on('error', fail)
    child.on('close', (status, signal) => {
      // Errors without a file or in the configuration (a wrong option), or a compiler that was stopped: the examples were not checked
      const failed = signal !== null || /^(?:.+\.json\(\d+,\d+\): )?error TS/m.test(output)

      if (failed) fail(new Error(`tsrs could not check the examples (${signal ?? status}):\n${output}`))
      else settle(output)
    })
  })

/** Checks the example files at `examplePaths` in one program and returns the compiler's errors in them. */
const checkProgram = async (name, examplePaths, compilerOptions) => {
  // A type error on purpose: tsrs stops before the types at some errors, and one that is ignored here would hide all the rest
  const sentinel = `.examples/${name}-sentinel.ts`
  const configurationPath = join(workspaceDirectory, '.examples', `${name}.json`)

  writeFileSync(join(workspaceDirectory, sentinel), 'export const sentinel: string = 0\n')
  writeFileSync(
    configurationPath,
    JSON.stringify({
      extends: '../tsconfig.base.json',
      compilerOptions: { ...compilerOptions, paths: Object.fromEntries(paths) },
      files: [sentinel, ...examplePaths].map(path => `../${path}`),
    }),
  )
  const output = await runCompiler(configurationPath)
  const diagnostics = [...output.matchAll(/^(.+)\((\d+),\d+\): error TS(\d+): (.*(?:\n[ \t]+.*)*)/gm)].map(([, path, line, code, message]) => ({
    path: path.replaceAll('\\', '/'),
    line: Number(line),
    code: Number(code),
    message,
  }))

  return { diagnostics, typesChecked: diagnostics.some(diagnostic => diagnostic.path === sentinel), output }
}

/** Writes a kind's examples beside their package, so they import what it installs, checks them and returns the errors. */
const checkKind = async ({ name, label, listFiles: listDocumented, readExamples, compilerOptions, isIgnored, lineOf }) => {
  const origins = new Map()
  // One program for every package, except those whose examples declare globals: the other packages' would see them
  const programs = new Map([[name, []]])

  for (const folder of packageFolders) {
    const directory = join(packagesDirectory, folder, '.examples', name)
    const examples = listDocumented(folder).flatMap(file => readExamples(file).map(example => ({ ...example, file: toRelative(file) })))
    const program = examples.some(example => /\bdeclare\s+(?:global|module)\b/.test(example.code)) ? `${name}-${folder}` : name

    mkdirSync(directory, { recursive: true })
    if (!programs.has(program)) programs.set(program, [])

    for (const example of examples) {
      const path = join(directory, `example${origins.size}.${example.extension}`)

      writeFileSync(path, example.code)
      origins.set(toRelative(path), example)
      programs.get(program).push(toRelative(path))
    }
  }

  if (origins.size === 0) throw new Error(`No ${label} found: check how scripts/check-examples.mjs lists them.`)

  const results = await Promise.all(Array.from(programs, ([program, examplePaths]) => checkProgram(program, examplePaths, compilerOptions)))
  const errors = results.flatMap(({ diagnostics, typesChecked, output }) => {
    const found = diagnostics.filter(diagnostic => origins.has(diagnostic.path) && !isIgnored(diagnostic))

    if (found.length === 0 && !typesChecked) throw new Error(`The types of the ${label} were not checked:\n${output}`)

    return found.map(({ path, line, code, message }) => {
      const origin = origins.get(path)

      return `${origin.file}:${lineOf(origin, line)} - TS${code}: ${message}`
    })
  })

  return { errors, summary: `${origins.size} ${label}` }
}

const removeExamples = () => {
  for (const directory of [workspaceDirectory, ...packageFolders.map(folder => join(packagesDirectory, folder))]) {
    rmSync(join(directory, '.examples'), { recursive: true, force: true })
  }
}

removeExamples()
mkdirSync(join(workspaceDirectory, '.examples'))

try {
  const results = await Promise.all(kinds.map(kind => checkKind(kind)))
  const errors = results.flatMap(result => result.errors)

  if (errors.length > 0) {
    console.error(errors.join('\n'))
    console.error(`Errors in the examples: ${errors.length}. Fix them, or mark a fence \`ts no-check\` if it cannot compile on its own.`)
    process.exitCode = 1
  } else {
    console.log(`${results.map(result => result.summary).join(' and ')} typecheck.`)
  }
} finally {
  removeExamples()
}
