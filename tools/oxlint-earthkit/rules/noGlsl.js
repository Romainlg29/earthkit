import { defineRule } from './define.js'

const banned = new Set(['glslFn', 'onBeforeCompile', 'ShaderMaterial', 'RawShaderMaterial', 'vertexShader', 'fragmentShader'])
const message = (name) => `${name} is GLSL: write the shader with TSL and a node material instead.`

export const noGlsl = defineRule('no-glsl', 'No GLSL: node materials and TSL only.', (context) => ({
  Identifier(node) {
    if (banned.has(node.name)) context.report({ node, message: message(node.name) })
  },
  JSXIdentifier(node) {
    if (/^(?:shaderMaterial|rawShaderMaterial|vertexShader|fragmentShader)$/.test(node.name)) context.report({ node, message: message(node.name) })
  },
  TaggedTemplateExpression(node) {
    if (node.tag.type === 'Identifier' && node.tag.name === 'glsl') context.report({ node, message: message('A glsl template') })
  },
}))
