import { defineRule } from './define.js'

const maximumPlainLines = 3
const maximumDescriptionLines = 6

const directive =
  /^\s*(?:oxlint-|eslint-|@ts-|istanbul ignore|c8 ignore|v8 ignore|prettier-ignore|biome-ignore|jscpd:|knip-ignore|#region|#endregion|\/\s*<reference)/

const contentLines = comment => comment.value.split('\n').map(line => line.replace(/^\s*\*?/, '').trim())

const nonBlank = lines => lines.filter(line => line !== '')

/** The lines of a JSDoc comment above its first tag: `@example` and the other tags are not counted. */
const descriptionLines = comment => {
  const lines = contentLines(comment)
  const firstTag = lines.findIndex(line => line.startsWith('@'))

  return nonBlank(firstTag === -1 ? lines : lines.slice(0, firstTag))
}

/** `//` comments on consecutive lines, each alone on its line, read as one comment. */
const lineCommentGroups = (comments, text) => {
  const groups = []
  let previous

  for (const comment of comments) {
    if (comment.type !== 'Line') continue

    const lineStart = text.lastIndexOf('\n', comment.range[0] - 1) + 1

    if (text.slice(lineStart, comment.range[0]).trim() !== '') {
      previous = undefined
      continue
    }

    if (previous?.loc.end.line === comment.loc.start.line - 1) groups.at(-1).push(comment)
    else groups.push([comment])

    previous = comment
  }

  return groups
}

export const commentLength = defineRule(
  'comment-length',
  'A comment over 3 lines, or a JSDoc description over 6 lines, belongs in a skill or SPIKE.md.',
  context => {
    const { sourceCode } = context

    return {
      'Program:exit'() {
        const comments = sourceCode.getAllComments()

        for (const comment of comments) {
          if (comment.type !== 'Block') continue

          const isJsdoc = comment.value.startsWith('*')
          const count = isJsdoc ? descriptionLines(comment).length : nonBlank(contentLines(comment)).length
          const limit = isJsdoc ? maximumDescriptionLines : maximumPlainLines

          if (count <= limit || directive.test(comment.value)) continue

          const where = isJsdoc ? 'JSDoc description' : 'comment'

          context.report({
            loc: comment.loc,
            message: `This ${where} has ${count} lines, over ${limit}: keep the reason in one short comment and move the explanation to the skill or docs/spike/SPIKE.md with a one-line pointer.`,
          })
        }

        for (const group of lineCommentGroups(comments, sourceCode.text)) {
          if (group.length <= maximumPlainLines || directive.test(group[0].value)) continue

          context.report({
            loc: { start: group[0].loc.start, end: group.at(-1).loc.end },
            message: `This comment has ${group.length} lines, over ${maximumPlainLines}: keep the reason in one short comment and move the explanation to the skill or docs/spike/SPIKE.md with a one-line pointer.`,
          })
        }
      },
    }
  },
)
