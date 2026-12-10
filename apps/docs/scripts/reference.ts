// Writes the API reference from the packages' public entry points with the TypeScript compiler, so every exported
// name, signature and doc comment on the site is the one that ships. Runs before every docs build and dev server; the
// pages are not committed.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

import { SECTIONS, type Section } from './referenceSections.ts'
import { failOnMissingDocumentation, missingDocumentation } from './documentation.ts'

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

/** An export's kind and the text of its signature. */
type Described = Pick<Entry, 'kind' | 'signature'>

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

const withLeadingSpace = (text: string | undefined): string => (text === undefined || text === '' ? '' : ` ${text}`)

const classHeader = (declaration: ts.ClassDeclaration, name: string): string => {
  const heritage = declaration.heritageClauses?.map(clause => clause.getText()).join(' ')
  const isAbstract = ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Abstract
  const typeParameters = declaration.typeParameters ? `<${declaration.typeParameters.map(parameter => parameter.getText()).join(', ')}>` : ''

  return `${isAbstract ? 'abstract ' : ''}class ${name}${typeParameters}${withLeadingSpace(heritage)} {`
}

const constructorLines = (member: ts.ConstructorDeclaration): string[] => {
  const signature = checker.getSignatureFromDeclaration(member)
  const lines = [`  constructor${signature ? parametersOf(signature, member) : '()'}`]

  for (const parameter of member.parameters) {
    const flags = ts.getCombinedModifierFlags(parameter)
    const isProperty = ts.isParameterPropertyDeclaration(parameter, member)

    if (!isProperty || flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue

    const type = parameter.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(parameter), parameter, typeFormat)

    lines.push(`  ${flags & ts.ModifierFlags.Readonly ? 'readonly ' : ''}${parameter.name.getText()}: ${type}`)
  }

  return lines
}

const accessorLine = (member: ts.GetAccessorDeclaration | ts.SetAccessorDeclaration, prefix: string, memberName: string): string => {
  if (ts.isGetAccessorDeclaration(member)) {
    const type = checker.typeToString(checker.getTypeAtLocation(member), member, typeFormat)

    return `  ${prefix}get ${memberName}(): ${type}`
  }

  const type = member.parameters[0]?.type?.getText() ?? 'unknown'

  return `  ${prefix}set ${memberName}(value: ${type})`
}

const memberLines = (member: ts.ClassElement): string[] => {
  const modifiers = (ts.canHaveModifiers(member) ? (ts.getModifiers(member) ?? []) : [])
    .filter(modifier => modifier.kind !== ts.SyntaxKind.PublicKeyword && modifier.kind !== ts.SyntaxKind.OverrideKeyword)
    .map(modifier => modifier.getText())
  const prefix = modifiers.length > 0 ? `${modifiers.join(' ')} ` : ''
  const memberName = member.name?.getText() ?? ''

  if (ts.isConstructorDeclaration(member)) return constructorLines(member)

  if (ts.isMethodDeclaration(member)) {
    const signature = checker.getSignatureFromDeclaration(member)

    return [`  ${prefix}${memberName}${signature ? methodText(signature, member) : '(): void'}`]
  }

  if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) return [accessorLine(member, prefix, memberName)]

  if (ts.isPropertyDeclaration(member)) {
    const type = member.type?.getText() ?? checker.typeToString(checker.getTypeAtLocation(member), member, typeFormat)

    return [`  ${prefix}${memberName}${member.questionToken ? '?' : ''}: ${type}`]
  }

  return []
}

const classSignature = (declaration: ts.ClassDeclaration, name: string): string => {
  const lines = [classHeader(declaration, name)]

  for (const member of declaration.members) {
    if (!isPublicMember(member) || ts.isClassStaticBlockDeclaration(member) || ts.isSemicolonClassElement(member)) continue

    lines.push(...memberLines(member))
  }

  lines.push('}')

  return lines.join('\n')
}

/** `<T>(a: A, b?: B): R`, with a destructured parameter named `destructuredName` rather than spelled out. */
const methodText = (signature: ts.Signature, declaration: ts.Node, destructuredName = 'options', withReturnType = true): string => {
  const typeParameterList = signature.typeParameters ?? []
  const typeParameters =
    typeParameterList.length > 0
      ? `<${typeParameterList.map(parameter => parameter.symbol.declarations?.[0]?.getText() ?? checker.typeToString(parameter)).join(', ')}>`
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
  const folder = relative.split('/')[0] ?? ''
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

  return (folder === '' ? undefined : names[folder]) ?? 'Other'
}

const constantSignature = (symbol: ts.Symbol, declaration: ts.Declaration, name: string): string => {
  const declared = ts.isVariableDeclaration(declaration) && declaration.type ? declaration.type.getText() : undefined

  return `const ${name}: ${declared ?? checker.typeToString(checker.getTypeOfSymbolAtLocation(symbol, declaration), declaration, typeFormat)}`
}

/** A variable is documented as a function only when it holds one: createContext() is callable but is a value. */
const valueSignature = (symbol: ts.Symbol, declaration: ts.FunctionDeclaration | ts.VariableDeclaration, name: string, isReact: boolean): Described => {
  const initializer = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined
  const holdsFunction =
    ts.isFunctionDeclaration(declaration) ||
    (initializer !== undefined && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer) || isWrappedComponent(initializer)))
  const callable = holdsFunction && checker.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures().length > 0

  if (!callable) return { kind: 'Constant', signature: constantSignature(symbol, declaration, name) }

  const kind: Entry['kind'] = /^use[A-Z]/.test(name) ? 'Hook' : isReact && /^[A-Z]/.test(name) ? 'Component' : 'Function'

  return { kind, signature: functionSignature(symbol, declaration, name, kind === 'Component' ? 'props' : 'options') }
}

/** The kind and signature of an export's declaration, or undefined for a declaration kind the reference does not list. */
const describeDeclaration = (symbol: ts.Symbol, declaration: ts.Declaration, name: string, isReact: boolean): Described | undefined => {
  if (ts.isClassDeclaration(declaration)) return { kind: 'Class', signature: classSignature(declaration, name) }

  if (ts.isInterfaceDeclaration(declaration)) return { kind: 'Interface', signature: declarationText(declaration) }

  if (ts.isTypeAliasDeclaration(declaration) || ts.isEnumDeclaration(declaration)) return { kind: 'Type', signature: declarationText(declaration) }

  if (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)) return valueSignature(symbol, declaration, name, isReact)

  return undefined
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
  const described = describeDeclaration(symbol, declaration, name, entryFile.includes('/react/'))

  if (described === undefined) return undefined

  const hasDescription = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim() !== ''
  const hasExample = symbol.getJsDocTags(checker).some(tag => tag.name === 'example')

  return {
    name,
    kind: described.kind,
    group: groupOf(sourceFile.fileName, root),
    documentation: documentationOf(symbol),
    signature: described.signature,
    sourceLink,
    hasDescription,
    hasExample,
  }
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
  return [...entries].sort((left, right) => KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) || left.name.localeCompare(right.name))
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

    if (entry.requireDocumentation === true) undocumented.push(...entries.flatMap(item => missingDocumentation(item, entry.importPath)))

    if (entry.splitByGroup !== true) {
      writeFileSync(`${folder}${entry.slug}.md`, page(entry.title, entry.description, entry.importPath, entries))
      pages.push(entry.slug)
      console.log(`reference: ${section.section}/${entry.slug} (${entries.length} exports)`)
      continue
    }

    const groups = [...new Set(entries.map(item => item.group))].sort(
      (left, right) => Object.keys(GROUP_DESCRIPTIONS).indexOf(left) - Object.keys(GROUP_DESCRIPTIONS).indexOf(right),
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
