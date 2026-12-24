import { terrainAspectDegrees, terrainElevationMeters, terrainSlopeDegrees, terrainSlopePercent, terrainWaterMask } from '@earthkit/globe/nodes'
import { abs, ceil, clamp, cos, float, floor, max, min, mix, pow, select, sign, sin, sqrt, sRGBTransferEOTF, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

import { isParsedTerrainExpression, parseTerrainExpression, type TerrainExpression, type TerrainExpressionNode, type TerrainInput } from './expression.js'

// TSL types each function per node type, but the walk mixes float, bool and vec3 nodes. So it works on one loose
// node type, and each TSL function is called through `shaderFunctions`: the same function, with that type.
interface TslChain {
  add(right: TslOperand): TslNode
  sub(right: TslOperand): TslNode
  mul(right: TslOperand): TslNode
  div(right: TslOperand): TslNode
  negate(): TslNode
  trunc(): TslNode
  not(): TslNode
  and(right: TslNode): TslNode
  or(right: TslNode): TslNode
  lessThan(right: TslOperand): TslNode
  lessThanEqual(right: TslOperand): TslNode
  greaterThan(right: TslOperand): TslNode
  greaterThanEqual(right: TslOperand): TslNode
  equal(right: TslOperand): TslNode
  notEqual(right: TslOperand): TslNode
}

type TslNode = Node & TslChain
type TslOperand = TslNode | number

interface ShaderFunctions {
  abs(value: TslNode): TslNode
  ceil(value: TslNode): TslNode
  clamp(value: TslNode, low: number, high: number): TslNode
  cos(value: TslNode): TslNode
  float(value: number): TslNode
  floor(value: TslNode): TslNode
  max(left: TslNode, right: TslNode): TslNode
  min(left: TslNode, right: TslNode): TslNode
  mix(from: TslNode, to: TslNode, factor: TslNode): TslNode
  pow(base: TslOperand, exponent: TslOperand): TslNode
  select(condition: TslNode, whenTrue: TslNode, whenFalse: TslNode): TslNode
  sign(value: TslNode): TslNode
  sin(value: TslNode): TslNode
  sqrt(value: TslNode): TslNode
  sRGBTransferEOTF(value: TslNode): TslNode
  vec3(red: TslOperand, green: TslOperand, blue: TslOperand): TslNode
}

const shaderFunctions = {
  abs,
  ceil,
  clamp,
  cos,
  float,
  floor,
  max,
  min,
  mix,
  pow,
  select,
  sign,
  sin,
  sqrt,
  sRGBTransferEOTF,
  vec3,
} as unknown as ShaderFunctions

type MathNode = Extract<TerrainExpressionNode, { kind: 'math' }>
type CompareNode = Extract<TerrainExpressionNode, { kind: 'compare' }>
type LogicNode = Extract<TerrainExpressionNode, { kind: 'logic' }>
type CaseNode = Extract<TerrainExpressionNode, { kind: 'case' }>
type StepNode = Extract<TerrainExpressionNode, { kind: 'step' }>
type InterpolateNode = Extract<TerrainExpressionNode, { kind: 'interpolate' }>

const INPUT_NODES: Record<TerrainInput, TslNode> = {
  elevation: terrainElevationMeters as unknown as TslNode,
  slope: terrainSlopeDegrees as unknown as TslNode,
  'slope-percent': terrainSlopePercent as unknown as TslNode,
  aspect: terrainAspectDegrees as unknown as TslNode,
  water: terrainWaterMask as unknown as TslNode,
}

const interpolationFactorNode = (x: TslNode, low: number, high: number, exponentialBase: number): TslNode => {
  const difference = high - low

  if (exponentialBase === 1) return shaderFunctions.clamp(x.sub(low).div(difference), 0, 1)

  if (exponentialBase > 1) {
    // As `interpolationFactor`: divided through by b^difference, which would overflow a float literal.
    const inverse = exponentialBase ** -difference

    return shaderFunctions.clamp(
      shaderFunctions
        .pow(shaderFunctions.float(exponentialBase), x.sub(high))
        .sub(inverse)
        .div(1 - inverse),
      0,
      1,
    )
  }

  return shaderFunctions.clamp(
    shaderFunctions
      .pow(shaderFunctions.float(exponentialBase), x.sub(low))
      .sub(1)
      .div(exponentialBase ** difference - 1),
    0,
    1,
  )
}

const mathNode = (node: MathNode): TslNode => {
  const operands = node.operands.map(operand => toNode(operand))
  const [first, second] = operands as [TslNode, TslNode]
  const rest = operands.slice(1)

  if (isRoundingOperator(node.operator)) return roundingNode(node.operator, first)

  switch (node.operator) {
    case '+':
      return rest.reduce((sum, value) => sum.add(value), first)
    case '-':
      return operands.length === 1 ? first.negate() : first.sub(second)
    case '*':
      return rest.reduce((product, value) => product.mul(value), first)
    case '/':
      return first.div(second)
    case '%':
      // Truncated like JavaScript and MapLibre, not floored like GLSL's mod.
      return first.sub(first.div(second).trunc().mul(second))
    case '^':
      return shaderFunctions.pow(first, second)
    case 'min':
      return rest.reduce((least, value) => shaderFunctions.min(least, value), first)
    case 'max':
      return rest.reduce((most, value) => shaderFunctions.max(most, value), first)
    case 'abs':
      return shaderFunctions.abs(first)
    case 'sqrt':
      return shaderFunctions.sqrt(first)
    case 'sin':
      return shaderFunctions.sin(first)
    case 'cos':
      return shaderFunctions.cos(first)
  }

  throw new Error('TerrainStyle: unreachable expression node.')
}

const compareNode = (node: CompareNode): TslNode => {
  const left = toNode(node.left)
  const right = toNode(node.right)

  switch (node.operator) {
    case '<':
      return left.lessThan(right)
    case '<=':
      return left.lessThanEqual(right)
    case '>':
      return left.greaterThan(right)
    case '>=':
      return left.greaterThanEqual(right)
    case '==':
      return left.equal(right)
    case '!=':
      return left.notEqual(right)
  }

  throw new Error('TerrainStyle: unreachable expression node.')
}

const logicNode = (node: LogicNode): TslNode => {
  const operands = node.operands.map(operand => toNode(operand))
  const [first] = operands as [TslNode]

  if (node.operator === '!') return first.not()

  const isAll = node.operator === 'all'

  return operands.slice(1).reduce((result, value) => (isAll ? result.and(value) : result.or(value)), first)
}

type RoundingOperator = 'round' | 'floor' | 'ceil'

const isRoundingOperator = (operator: MathNode['operator']): operator is RoundingOperator =>
  operator === 'round' || operator === 'floor' || operator === 'ceil'

const roundingNode = (operator: RoundingOperator, first: TslNode): TslNode => {
  switch (operator) {
    case 'round':
      // MapLibre rounds halves away from zero, unlike WGSL round.
      return shaderFunctions.floor(shaderFunctions.abs(first).add(0.5)).mul(shaderFunctions.sign(first))
    case 'floor':
      return shaderFunctions.floor(first)
    case 'ceil':
      return shaderFunctions.ceil(first)
  }
}

const caseNode = (node: CaseNode): TslNode => {
  // From the fallback back to the first branch, so the first true condition wins.
  let result = toNode(node.fallback)

  for (let index = node.branches.length - 1; index >= 0; index--) {
    const [condition, output] = node.branches[index]!

    result = shaderFunctions.select(toNode(condition), toNode(output), result)
  }

  return result
}

const stepNode = (node: StepNode): TslNode => {
  const x = toNode(node.input)
  let result = toNode(node.base)

  for (const [stop, output] of node.stops) result = shaderFunctions.select(x.greaterThanEqual(stop), toNode(output), result)

  return result
}

const interpolateNode = (node: InterpolateNode): TslNode => {
  // Each segment's factor is 0 before it and 1 after it, so mixing segment by segment lands on the right one.
  const x = toNode(node.input)
  const { stops } = node
  let result = toNode(stops[0]![1])

  for (let index = 0; index < stops.length - 1; index++) {
    const factor = interpolationFactorNode(x, stops[index]![0], stops[index + 1]![0], node.exponentialBase)

    result = shaderFunctions.mix(result, toNode(stops[index + 1]![1]), factor)
  }

  return result
}

const toNode = (node: TerrainExpressionNode): TslNode => {
  switch (node.kind) {
    case 'number':
      return shaderFunctions.float(node.value)
    case 'boolean':
      return shaderFunctions.float(node.value ? 1 : 0).greaterThan(0.5)
    case 'color': {
      const [red, green, blue] = node.value

      return shaderFunctions.vec3(red, green, blue)
    }
    case 'input':
      return INPUT_NODES[node.name]
    case 'math':
      return mathNode(node)
    case 'compare':
      return compareNode(node)
    case 'logic':
      return logicNode(node)
    case 'rgb': {
      const [red, green, blue] = node.channels

      return shaderFunctions.clamp(shaderFunctions.vec3(toNode(red), toNode(green), toNode(blue)).div(255), 0, 1)
    }
    case 'case':
      return caseNode(node)
    case 'step':
      return stepNode(node)
    case 'interpolate':
      return interpolateNode(node)
  }

  throw new Error('TerrainStyle: unreachable expression node.')
}

/**
 * Compiles a colour expression into a TSL node for a terrain material's `colorNode`: the ground's colour per pixel,
 * in linear RGB. Colours blend in sRGB, as MapLibre does, then convert. Throws, stating the fix, on an invalid
 * expression. Compile once and share the node between every tile's material, so the shader compiles once.
 *
 * @example
 * import { compileTerrainColor } from '@earthkit/terrain-style'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const material = new MeshStandardNodeMaterial()
 * material.colorNode = compileTerrainColor(['interpolate', ['linear'], ['slope'], 0, '#4f7f45', 45, '#8a8580'])
 */
export const compileTerrainColor = (expression: TerrainExpression | TerrainExpressionNode): Node<'vec3'> => {
  const parsed = isParsedTerrainExpression(expression) ? expression : parseTerrainExpression(expression, 'color')

  if (parsed.type !== 'color') throw new Error(`TerrainStyle: the colour expression gives a ${parsed.type}; give colours as outputs, for example "#4f7f45".`)

  return shaderFunctions.sRGBTransferEOTF(toNode(parsed)) as unknown as Node<'vec3'>
}

/**
 * Compiles a number expression into a TSL float node (for a material's `roughnessNode`, an opacity, a height).
 *
 * @example
 * import { compileTerrainNumber } from '@earthkit/terrain-style'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const material = new MeshStandardNodeMaterial()
 * // Rougher on steep ground.
 * material.roughnessNode = compileTerrainNumber(['interpolate', ['linear'], ['slope'], 0, 0.6, 45, 1])
 */
export const compileTerrainNumber = (expression: TerrainExpression | TerrainExpressionNode): Node<'float'> => {
  const parsed = isParsedTerrainExpression(expression) ? expression : parseTerrainExpression(expression, 'number')

  if (parsed.type !== 'number') throw new Error(`TerrainStyle: the number expression gives a ${parsed.type}; give numbers as outputs.`)

  return toNode(parsed) as unknown as Node<'float'>
}
