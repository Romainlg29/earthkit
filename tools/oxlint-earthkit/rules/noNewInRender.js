import { defineRule } from './define.js'

const hooks = new Set(['useMemo', 'useState'])

const hookName = (callee) => {
  if (callee.type === 'Identifier') return callee.name
  return callee.type === 'MemberExpression' && callee.property.type === 'Identifier' ? callee.property.name : undefined
}

const isFunction = (node) => /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(node.type)

export const noNewInRender = defineRule(
  'no-new-in-render',
  'Make instances with `useInstance`, not `new` inside `useMemo` or `useState`.',
  (context) => ({
    NewExpression(node) {
      // `new URLSearchParams(…).has(…)` keeps nothing: only a `new` that the hook keeps is a leak
      if (node.parent.type === 'MemberExpression' && node.parent.object === node) return
      let current = node.parent
      while (current && !isFunction(current)) current = current.parent
      const call = current?.parent
      if (call?.type !== 'CallExpression' || call.arguments[0] !== current || !hooks.has(hookName(call.callee) ?? '')) return
      context.report({ node, message: `\`new\` inside ${hookName(call.callee)} runs in render and is never disposed: make it with \`useInstance(() => new …, [dependencies])\` instead.` })
    },
  }),
)
