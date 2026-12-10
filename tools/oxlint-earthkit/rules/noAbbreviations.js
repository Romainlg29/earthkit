import { defineRule } from './define.js'

const banned = new Map([
  ['ms', 'Milliseconds'],
  ['deg', 'Degrees'],
  ['rad', 'Radians'],
  ['lng', 'Longitude'],
  ['lat', 'Latitude'],
  ['pos', 'Position'],
  ['opts', 'Options'],
  ['cfg', 'Configuration'],
  ['btn', 'Button'],
])

const words = (name) => name.split(/_|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean)

const bannedWord = (name) => words(name).find((word) => banned.has(word.toLowerCase()))

export const noAbbreviations = defineRule(
  'no-abbreviations',
  'Names are spelled out: no Ms, Deg, Rad, Lng, Lat, Pos, Opts, Cfg or Btn.',
  (context) => {
    const check = (node) => {
      if (node?.type !== 'Identifier') return
      const word = bannedWord(node.name)
      if (word === undefined) return
      context.report({ node, message: `Spell out ${node.name}: write ${banned.get(word.toLowerCase())} in full, and put the unit in the name (\`heightMeters\`).` })
    }
    const checkPattern = (node) => {
      if (!node) return
      if (node.type === 'Identifier') check(node)
      else if (node.type === 'AssignmentPattern') checkPattern(node.left)
      else if (node.type === 'RestElement') checkPattern(node.argument)
      else if (node.type === 'ArrayPattern') node.elements.forEach(checkPattern)
      else if (node.type === 'ObjectPattern') {
        for (const property of node.properties) checkPattern(property.type === 'RestElement' ? property.argument : property.value)
      }
    }
    const checkParameters = (node) => node.params.forEach(checkPattern)
    return {
      VariableDeclarator: (node) => checkPattern(node.id),
      FunctionDeclaration: (node) => {
        check(node.id)
        checkParameters(node)
      },
      FunctionExpression: checkParameters,
      ArrowFunctionExpression: checkParameters,
      ClassDeclaration: (node) => check(node.id),
      MethodDefinition: (node) => !node.computed && check(node.key),
      PropertyDefinition: (node) => !node.computed && check(node.key),
      Property: (node) => !node.computed && node.parent.type === 'ObjectExpression' && check(node.key),
      TSPropertySignature: (node) => !node.computed && check(node.key),
      TSMethodSignature: (node) => !node.computed && check(node.key),
      TSInterfaceDeclaration: (node) => check(node.id),
      TSTypeAliasDeclaration: (node) => check(node.id),
    }
  },
)
