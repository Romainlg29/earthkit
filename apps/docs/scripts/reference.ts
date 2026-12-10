// Writes the API reference from the packages' public entry points with the TypeScript compiler, so every exported
// name, signature and doc comment on the site is the one that ships. Runs before every docs build and dev server; the
// pages are not committed.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

import { failOnMissingDocumentation, missingDocumentation } from './documentation.ts'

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

interface Section {
  section: string
  repositoryPath: string
  entryPoints: EntryPoint[]
}

const SECTIONS: Section[] = [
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

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url))
const contentRoot = fileURLToPath(new URL('../content/docs/', import.meta.url))
const repositoryUrl = 'https://github.com/Romainlg29/earthkit/blob/master/'

const program = ts.createProgram(
  SECTIONS.flatMap(section => section.entryPoints.map(entry => repositoryRoot + entry.file)),
  {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  },
)
const checker = program.getTypeChecker()
const typeFormat = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope | ts.TypeFormatFlags.WriteArrowStyleSignature

interface Entry {
  name: string
  kind: 'Component' | 'Hook' | 'Class' | 'Function' | 'Constant' | 'Interface' | 'Type'
  group: string
  documentation: string
  signature: string
  sourceLink: string
  hasDescription: boolean
  hasExample: boolean
}

const KIND_ORDER: Entry['kind'][] = ['Component', 'Hook', 'Class', 'Function', 'Constant', 'Interface', 'Type']

const documentationOf = (symbol: ts.Symbol): string => {
  const tags = symbol.getJsDocTags(checker)
  const parts = [ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim()]
  const deprecated = tags.find(tag => tag.name === 'deprecated')

  if (deprecated) parts.unshift(`**Deprecated.** ${ts.displayPartsToString(deprecated.text).trim()}`)

  for (const tag of tags.filter(tag => tag.name === 'example')) {
    const example = ts.displayPartsToString(tag.text).trim()

    if (!example) continue

    parts.push(example.startsWith('```') ? example : ['```tsx', example, '```'].join('\n'))
  }

  return parts.filter(Boolean).join('\n\n')
}

/** The source text of a declaration without its leading doc comment. */
const declarationText = (declaration: ts.Node): string => {
  const source = declaration.getSourceFile().text

  return source.slice(declaration.getStart(), declaration.getEnd()).replace(/^export\s+(declare\s+)?(default\s+)?/, '')
}

const isPublicMember = (member: ts.ClassElement): boolean => {
  const flags = ts.getCombinedModifierFlags(member as ts.Declaration)

  // protected members are for subclasses; the extending guide covers them, the reference lists what an app calls
  if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return false

  if (member.name && ts.isPrivateIdentifier(member.name)) return false

  return true
}

const classSignature = (declaration: ts.ClassDeclaration, name: string): string => {
  const heritage = declaration.heritageClauses?.map(clause => clause.getText()).join(' ')
  const isAbstract = ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Abstract
  const lines = [
    `${isAbstract ? 'abstract ' : ''}class ${name}${declaration.typeParameters ? `<${declaration.typeParameters.map(parameter => parameter.getText()).join(', ')}>` : ''}${heritage ? ` ${heritage}` : ''} {`,
  ]

  for (const member of declaration.members) {
    if (!isPublicMember(member) || ts.isClassStaticBlockDeclaration(member) || ts.isSemicolonClassElement(member)) continue

    const modifiers = (ts.canHaveModifiers(member) ? (ts.getModifiers(member) ?? []) : [])
      .filter(modifier => modifier.kind !== ts.SyntaxKind.PublicKeyword && modifier.kind !== ts.SyntaxKind.OverrideKeyword)
      .map(modifier => modifier.getText())
    const prefix = modifiers.length > 0 ? `${modifiers.join(' ')} ` : ''
    const memberName = member.name?.getText() ?? ''

    if (ts.isConstructorDeclaration(member)) {
      const signature = checker.getSignatureFromDeclaration(member)

      lines.push(`  constructor${signature ? parametersOf(signature, member) : '()'}`)
      for (const parameter of member.parameters) {
        const flags = ts.getCombinedModifierFlags(parameter)
        const isProperty = ts.isParameterPropertyDeclaration(parameter, member)

        if (!isProperty || flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue

        const type = parameter.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(parameter), parameter, typeFormat)

        lines.push(`  ${flags & ts.ModifierFlags.Readonly ? 'readonly ' : ''}${parameter.name.getText()}: ${type}`)
      }
    } else if (ts.isMethodDeclaration(member)) {
      const signature = checker.getSignatureFromDeclaration(member)

      lines.push(`  ${prefix}${memberName}${signature ? methodText(signature, member) : '(): void'}`)
    } else if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
      const keyword = ts.isGetAccessorDeclaration(member) ? 'get' : 'set'
      const type = ts.isGetAccessorDeclaration(member)
        ? checker.typeToString(checker.getTypeAtLocation(member), member, typeFormat)
        : (member.parameters[0]?.type?.getText() ?? 'unknown')

      lines.push(ts.isGetAccessorDeclaration(member) ? `  ${prefix}${keyword} ${memberName}(): ${type}` : `  ${prefix}${keyword} ${memberName}(value: ${type})`)
    } else if (ts.isPropertyDeclaration(member)) {
      const type = member.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(member), member, typeFormat)

      lines.push(`  ${prefix}${memberName}${member.questionToken ? '?' : ''}: ${type}`)
    }
  }

  lines.push('}')

  return lines.join('\n')
}

/** `<T>(a: A, b?: B): R`, with a destructured parameter named `destructuredName` rather than spelled out. */
const methodText = (signature: ts.Signature, declaration: ts.Node, destructuredName = 'options', withReturnType = true): string => {
  const typeParameters = signature.typeParameters?.length
    ? `<${signature.typeParameters.map(parameter => parameter.symbol.declarations?.[0]?.getText() ?? checker.typeToString(parameter)).join(', ')}>`
    : ''
  const parameters = signature.parameters.map(parameter => {
    const parameterDeclaration = parameter.valueDeclaration as ts.ParameterDeclaration | undefined
    const optional = parameterDeclaration && (parameterDeclaration.questionToken || parameterDeclaration.initializer) ? '?' : ''
    const rest = parameterDeclaration?.dotDotDotToken ? '...' : ''
    const name = parameterDeclaration && !ts.isIdentifier(parameterDeclaration.name) ? destructuredName : parameter.name
    const type =
      parameterDeclaration?.type?.getText() ?? checker.typeToString(checker.getTypeOfSymbolAtLocation(parameter, declaration), declaration, typeFormat)

    return `${rest}${name}${optional}: ${type}`
  })

  if (!withReturnType) return `(${parameters.join(', ')})`

  return `${typeParameters}(${parameters.join(', ')}): ${checker.typeToString(signature.getReturnType(), declaration, typeFormat)}`
}

const parametersOf = (signature: ts.Signature, declaration: ts.Node): string => {
  return methodText(signature, declaration, 'options', false)
}

const functionSignature = (symbol: ts.Symbol, declaration: ts.Node, name: string, destructuredName: string): string => {
  const type = checker.getTypeOfSymbolAtLocation(symbol, declaration)
  const signatures = type.getCallSignatures()

  if (signatures.length === 0) return `const ${name}: ${checker.typeToString(type, declaration, typeFormat)}`

  return signatures.map(signature => `function ${name}${methodText(signature, declaration, destructuredName)}`).join('\n')
}

const GROUP_DESCRIPTIONS: Record<string, string> = {
  Engine: 'Earth, Terrain, Imagery, coordinates and the frame loop.',
  'Tiles and imagery': 'Terrain and raster sources, overlays, markers and the imagery compositor.',
  'Vector styles': 'MapLibre style layers, labels, feature queries and layer events.',
  Atmosphere: 'Precomputed scattering, the sun and the sky.',
  Plugins: 'The plugin API and the registries plugins extend.',
  Controls: 'Camera controls and on-screen control helpers.',
  'Camera and view': 'Camera moves, views and the globe to flat map morph.',
  Other: 'Exports outside the main folders.',
}

const slugOf = (group: string): string => {
  return group.toLowerCase().replaceAll(/[^a-z]+/g, '-')
}

/** `memo(...)` and `forwardRef(...)` hold components. */
const isWrappedComponent = (node: ts.Expression): boolean => {
  return ts.isCallExpression(node) && /(^|\.)(memo|forwardRef)$/.test(node.expression.getText())
}

const groupOf = (fileName: string, root: string): string => {
  const relative = fileName.slice(root.length).replace(/^\/?src\//, '')
  const folder = relative.split('/')[0]
  const names: Record<string, string> = {
    core: 'Engine',
    tiles: 'Tiles and imagery',
    vector: 'Vector styles',
    atmosphere: 'Atmosphere',
    plugins: 'Plugins',
    controls: 'Controls',
    view: 'Camera and view',
    react: 'Components and hooks',
  }

  return (folder && names[folder]) || 'Other'
}

const describe = (exported: ts.Symbol, entryFile: string, section: Section): Entry | undefined => {
  const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
  const declaration = symbol.declarations?.[0]

  if (!declaration) return undefined

  const sourceFile = declaration.getSourceFile()

  if (sourceFile.isDeclarationFile) return undefined

  const name = exported.name
  const root = repositoryRoot + section.repositoryPath
  const line = sourceFile.getLineAndCharacterOfPosition(declaration.getStart()).line + 1
  const sourceLink = `${repositoryUrl}${sourceFile.fileName.slice(repositoryRoot.length)}#L${line}`
  const isReact = entryFile.includes('/react/')
  let kind: Entry['kind']
  let signature: string

  if (ts.isClassDeclaration(declaration)) {
    kind = 'Class'
    signature = classSignature(declaration, name)
  } else if (ts.isInterfaceDeclaration(declaration)) {
    kind = 'Interface'
    signature = declarationText(declaration)
  } else if (ts.isTypeAliasDeclaration(declaration)) {
    kind = 'Type'
    signature = declarationText(declaration)
  } else if (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)) {
    // a variable is documented as a function only when it holds one: createContext() is callable but is a value
    const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined
    const holdsFunction =
      ts.isFunctionDeclaration(declaration) ||
      (initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer) || isWrappedComponent(initializer)))
    const callable = holdsFunction && checker.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures().length > 0

    if (!callable) {
      kind = 'Constant'
      const declared = ts.isVariableDeclaration(declaration) && declaration.type ? declaration.type.getText() : undefined

      signature = `const ${name}: ${declared ?? checker.typeToString(checker.getTypeOfSymbolAtLocation(symbol, declaration), declaration, typeFormat)}`
    } else {
      kind = /^use[A-Z]/.test(name) ? 'Hook' : isReact && /^[A-Z]/.test(name) ? 'Component' : 'Function'
      signature = functionSignature(symbol, declaration, name, kind === 'Component' ? 'props' : 'options')
    }
  } else if (ts.isEnumDeclaration(declaration)) {
    kind = 'Type'
    signature = declarationText(declaration)
  } else {
    return undefined
  }

  const hasDescription = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim() !== ''
  const hasExample = symbol.getJsDocTags(checker).some(tag => tag.name === 'example')

  return { name, kind, group: groupOf(sourceFile.fileName, root), documentation: documentationOf(symbol), signature, sourceLink, hasDescription, hasExample }
}

/** Keeps headings in the doc comments below the entry's own level. */
const demoteHeadings = (text: string): string => {
  let inFence = false

  return text
    .split('\n')
    .map(line => {
      if (/^\s*```/.test(line)) inFence = !inFence

      return inFence ? line : line.replace(/^#{1,3} /, '#### ')
    })
    .join('\n')
}

const entryLines = (item: Entry, headingLevel: string): string[] => {
  const lines = [`${headingLevel} ${item.name}`, '', `${item.kind} · [source](${item.sourceLink})`, '', '```ts', item.signature, '```', '']

  if (item.documentation) lines.push(demoteHeadings(item.documentation), '')

  return lines
}

const sortEntries = (entries: Entry[]): Entry[] => {
  return [...entries].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name))
}

const frontmatter = (title: string, description: string, intro: string): string[] => {
  return ['---', `title: ${title}`, `description: ${description}`, '---', '', intro, '']
}

const page = (title: string, description: string, importPath: string, entries: Entry[]): string => {
  const lines = frontmatter(title, description, `Import from \`${importPath}\`.`)

  for (const kind of KIND_ORDER) {
    const ofKind = sortEntries(entries.filter(item => item.kind === kind))

    if (ofKind.length === 0) continue

    lines.push(`## ${kind === 'Class' ? 'Classes' : `${kind}s`}`, '')
    for (const item of ofKind) lines.push(...entryLines(item, '###'))
  }

  return lines.join('\n')
}

const undocumented: string[] = []

for (const section of SECTIONS) {
  const folder = `${contentRoot}${section.section}/reference/`

  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  const pages: string[] = []

  for (const entry of section.entryPoints) {
    const sourceFile = program.getSourceFile(repositoryRoot + entry.file)

    if (!sourceFile) throw new Error(`Cannot read ${entry.file}; check the entry point path in scripts/reference.ts`)

    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)

    if (!moduleSymbol) throw new Error(`${entry.file} exports nothing`)

    const entries = checker
      .getExportsOfModule(moduleSymbol)
      .map(exported => describe(exported, entry.file, section))
      .filter((item): item is Entry => item !== undefined)

    if (entry.requireDocumentation) undocumented.push(...entries.flatMap(item => missingDocumentation(item, entry.importPath)))

    if (!entry.splitByGroup) {
      writeFileSync(`${folder}${entry.slug}.md`, page(entry.title, entry.description, entry.importPath, entries))
      pages.push(entry.slug)
      console.log(`reference: ${section.section}/${entry.slug} (${entries.length} exports)`)
      continue
    }

    const groups = [...new Set(entries.map(item => item.group))].sort(
      (a, b) => Object.keys(GROUP_DESCRIPTIONS).indexOf(a) - Object.keys(GROUP_DESCRIPTIONS).indexOf(b),
    )

    for (const group of groups) {
      const inGroup = entries.filter(item => item.group === group)

      writeFileSync(`${folder}${slugOf(group)}.md`, page(group, GROUP_DESCRIPTIONS[group] ?? group, entry.importPath, inGroup))
      pages.push(slugOf(group))
      console.log(`reference: ${section.section}/${slugOf(group)} (${inGroup.length} exports)`)
    }
  }

  writeFileSync(`${folder}meta.json`, `${JSON.stringify({ title: 'Reference', pages }, null, 2)}\n`)
}

failOnMissingDocumentation(undocumented)
