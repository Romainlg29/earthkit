import { defineRule } from './define.js'

export const noPrivateFields = defineRule(
  'no-private-fields',
  'Use `protected` instead of `#private` so classes stay extensible.',
  (context) => ({
    PrivateIdentifier(node) {
      const { type, key } = node.parent
      if (key !== node || !/^(PropertyDefinition|MethodDefinition|AccessorProperty)$/.test(type)) return
      context.report({ node, message: `Replace #${node.name} with a \`protected\` member: \`protected\` keeps the class extensible.` })
    },
  }),
)
