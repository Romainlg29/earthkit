import { relative, resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')

/** The path of a file from the repository root, with forward slashes on every system. */
const repositoryPath = filename => relative(root, filename).split(sep).join('/')

/**
 * Wraps `create` so `create` gets the file's path from the root.
 * `scope` limits a rule to the files whose path matches it.
 */
export const defineRule = (name, description, create, scope) => ({
  meta: { type: 'problem', docs: { description } },
  create: context => {
    const path = repositoryPath(context.filename)

    if (scope && !scope.test(path)) return {}

    return create(context, path)
  },
})
