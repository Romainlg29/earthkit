import { defineRule } from './define.js'

const capitalized = /^[A-Z]/

export const noDottedCompoundParts = defineRule(
  'no-dotted-compound-parts',
  'Every part of a compound component is a flat export, never `Component.Part = …`.',
  context => ({
    CallExpression(node) {
      const { callee } = node

      if (callee.type !== 'MemberExpression' || callee.object.name !== 'Object' || callee.property.name !== 'assign') return

      const [target, parts] = node.arguments

      if (target?.type === 'Identifier' && capitalized.test(target.name) && parts?.type === 'ObjectExpression') {
        context.report({
          node,
          message: `Export the parts of ${target.name} as their own names instead of Object.assign(${target.name}, …): parts stay flat exports.`,
        })
      }
    },
    AssignmentExpression(node) {
      const { left } = node

      if (left.type !== 'MemberExpression' || left.computed || left.object.type !== 'Identifier' || left.property.type !== 'Identifier') return

      if (!capitalized.test(left.object.name) || !capitalized.test(left.property.name)) return

      context.report({
        node,
        message: `Export ${left.object.name}${left.property.name} as its own name instead of assigning ${left.object.name}.${left.property.name}: parts stay flat exports.`,
      })
    },
  }),
)
