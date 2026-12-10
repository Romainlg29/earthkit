import { isAllowlisted, repositoryPath } from '../allowlist.js'

/**
 * Wraps `create` so a rule never runs on a file of its allowlist, and `create` gets the file's path from the root.
 * `scope` limits a rule to the files whose path matches it.
 */
export const defineRule = (name, description, create, scope) => ({
  meta: { type: 'problem', docs: { description } },
  create: context => {
    const path = repositoryPath(context.filename)

    if ((scope && !scope.test(path)) || isAllowlisted(name, context.filename)) return {}

    return create(context, path)
  },
})
