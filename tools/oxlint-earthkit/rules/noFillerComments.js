import { defineRule } from './define.js'

const fillerOpening = /^(?:this (?:function|method)\b|here we\b|note that\b|simply\b|basically\b|it(?:'|’)s important\b|it is important\b|step \d+\b)/i
const banner = /^[-=#*~_+/\\.]{4,}|[-=#*~_+]{4,}$/
// Plain symbols such as ↔ and ✓ are fine in a comment: only pictures count
const emoji = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u

/** What is wrong with a comment's lines, or `undefined`. A filler phrase only counts where the comment opens. */
const problem = (lines) => {
  if (lines.some((line) => emoji.test(line))) return 'an emoji'
  if (lines.some((line) => banner.test(line))) return 'a banner line'
  const opening = lines[0]
  return opening !== undefined && fillerOpening.test(opening) ? `the filler opening "${opening.split(/\s+/).slice(0, 2).join(' ')}"` : undefined
}

export const noFillerComments = defineRule(
  'no-filler-comments',
  'No filler openings, banner lines or emoji in comments.',
  (context) => ({
    'Program:exit'() {
      for (const comment of context.sourceCode.getAllComments()) {
        const lines = comment.value
          .split('\n')
          .map((line) => line.replace(/^\s*\*?\s*/, '').trim())
          .filter((line) => line !== '')
        const found = problem(lines)
        if (found !== undefined) context.report({ loc: comment.loc, message: `Remove ${found} from this comment: open with the reason or the constraint, or delete the comment.` })
      }
    },
  }),
)
