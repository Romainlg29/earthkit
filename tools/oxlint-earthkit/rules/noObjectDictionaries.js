import { defineRule } from './define.js'

// A type that says "any string key": `Record<string, …>`, `{ [key: string]: … }`, or an `{}` or `Object.create(null)` value
const dictionaryType = /Record<\s*(?:string|symbol|number|PropertyKey)\b|\[\s*\w+\s*:\s*(?:string|symbol|number)\s*\]|^\{\s*\}$/

const isObjectCreateNull = node =>
  node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.name === 'Object' && node.callee.property.name === 'create'

/** Whether a declaration's type or initializer makes its object a dictionary: a Record or index signature, `{}`, or `Object.create(null)`. */
const isDictionaryDeclaration = (sourceCode, annotation, init) =>
  (annotation !== null &&
    dictionaryType.test(
      sourceCode
        .getText(annotation.typeAnnotation ?? annotation)
        .replaceAll(/\s+/g, ' ')
        .trim(),
    )) ||
  (init?.type === 'ObjectExpression' && init.properties.length === 0 && annotation === null) ||
  isObjectCreateNull(init)

/** The name a member's object goes by: `table` for `table[key]`, `cache` for `this.cache[key]`. */
const holderName = member => {
  const { object } = member

  if (object.type === 'Identifier') return object.name

  return object.type === 'MemberExpression' && !object.computed && object.object.type === 'ThisExpression' ? object.property.name : undefined
}

const message = 'Use a `Map` instead of a plain object as a dictionary: a computed key on an object is slow and collides with inherited names.'

export const noObjectDictionaries = defineRule(
  'no-object-dictionaries',
  'Use a Map, not `object[key] = …` or `delete object[key]`, on an object used as a dictionary.',
  context => {
    const { sourceCode } = context
    // Without types, an object is a dictionary when its declaration in this file says so
    const dictionaries = new Set()
    const uses = []
    const declare = (id, annotationOrNull, init) => {
      const annotation = annotationOrNull ?? null
      const name = id?.type === 'Identifier' ? id.name : id?.type === 'PrivateIdentifier' ? undefined : id?.name

      if (name !== undefined && isDictionaryDeclaration(sourceCode, annotation, init)) dictionaries.add(name)
    }
    const use = (node, member) => {
      if (member.type === 'MemberExpression' && member.computed) uses.push({ node, name: holderName(member) })
    }

    return {
      VariableDeclarator: node => declare(node.id, node.id.typeAnnotation, node.init),
      Identifier(node) {
        if (
          node.typeAnnotation &&
          /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|TSEmptyBodyFunctionExpression)$/.test(node.parent?.type)
        ) {
          declare(node, node.typeAnnotation, null)
        }
      },
      PropertyDefinition: node => declare(node.key, node.typeAnnotation, node.value),
      AssignmentExpression: node => use(node, node.left),
      UnaryExpression: node => node.operator === 'delete' && use(node, node.argument),
      'Program:exit'() {
        for (const { node, name } of uses) if (name !== undefined && dictionaries.has(name)) context.report({ node, message })
      },
    }
  },
)
