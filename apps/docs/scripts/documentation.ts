// What `requireDocumentation` entry points of scripts/reference.ts must carry: a description on every export, and an
// @example on every function, class, component and hook.

interface Documented {
  name: string
  kind: string
  sourceLink: string
  hasDescription: boolean
  hasExample: boolean
}

/** The problems of one export, as lines for the build's error message. */
export const missingDocumentation = (item: Documented, importPath: string): string[] => {
  const needsExample = ['Class', 'Function', 'Component', 'Hook'].includes(item.kind)
  const missing = !item.hasDescription ? 'description' : needsExample && !item.hasExample ? '@example' : ''

  return missing ? [`${importPath}: ${item.name} has no ${missing} (${item.sourceLink})`] : []
}

/** Fails the build, listing every problem, when there is one. */
export const failOnMissingDocumentation = (problems: string[]): void => {
  if (problems.length === 0) return

  console.error(`${problems.length} export(s) lack required documentation:\n${problems.join('\n')}`)
  process.exit(1)
}
