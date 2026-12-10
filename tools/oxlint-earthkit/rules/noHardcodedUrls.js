import { defineRule } from './define.js'

const url = /\b(?:https?|wss?):\/\/(?!www\.w3\.org\/)\S/

const message = 'Take this URL from the app (an option or a prop): the library makes no network request of its own.'

export const noHardcodedUrls = defineRule(
  'no-hardcoded-urls',
  'No hardcoded URLs in library source: every URL comes from the app.',
  (context) => ({
    Literal(node) {
      if (typeof node.value === 'string' && url.test(node.value)) context.report({ node, message })
    },
    TemplateElement(node) {
      if (url.test(node.value.cooked ?? node.value.raw)) context.report({ node, message })
    },
  }),
  /(?:^|\/)packages\/[^/]+\/src\//,
)
