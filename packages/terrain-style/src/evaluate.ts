import {
  type TerrainColor,
  type TerrainExpression,
  type TerrainExpressionNode,
  type TerrainInputValues,
  isParsedTerrainExpression,
  parseExpressionAt,
} from './expression.js'

type MathNode = Extract<TerrainExpressionNode, { kind: 'math' }>
type CompareNode = Extract<TerrainExpressionNode, { kind: 'compare' }>
type LogicNode = Extract<TerrainExpressionNode, { kind: 'logic' }>
type RgbNode = Extract<TerrainExpressionNode, { kind: 'rgb' }>
type CaseNode = Extract<TerrainExpressionNode, { kind: 'case' }>
type StepNode = Extract<TerrainExpressionNode, { kind: 'step' }>
type InterpolateNode = Extract<TerrainExpressionNode, { kind: 'interpolate' }>

/**
 * Where `x` lies between two interpolation stops: 0 at `low`, 1 at `high`, as MapLibre computes it.
 *
 * @example
 * import { interpolationFactor } from '@earthkit/terrain-style'
 *
 * // Halfway between stops at 0 m and 2000 m on a linear ramp.
 * const factor = interpolationFactor(1000, 0, 2000, 1)
 */
export const interpolationFactor = (x: number, low: number, high: number, exponentialBase: number): number => {
  const difference = high - low
  const progress = x - low

  if (difference === 0) return 0

  if (exponentialBase === 1) return Math.min(Math.max(progress / difference, 0), 1)

  if (exponentialBase > 1) {
    // (b^progress - 1) / (b^difference - 1), divided through by b^difference: b^difference overflows over metres
    // (1.5^1000), its inverse only underflows to 0.
    const inverse = exponentialBase ** -difference

    return Math.min(Math.max((exponentialBase ** (x - high) - inverse) / (1 - inverse), 0), 1)
  }

  return Math.min(Math.max((exponentialBase ** progress - 1) / (exponentialBase ** difference - 1), 0), 1)
}

type Value = number | boolean | TerrainColor

const mixValues = (start: Value, end: Value, progress: number): Value => {
  if (typeof start === 'number') return start + ((end as number) - start) * progress

  const startColor = start as TerrainColor
  const endColor = end as TerrainColor

  return [
    startColor[0] + (endColor[0] - startColor[0]) * progress,
    startColor[1] + (endColor[1] - startColor[1]) * progress,
    startColor[2] + (endColor[2] - startColor[2]) * progress,
  ]
}

const evaluateNumber = (node: TerrainExpressionNode, inputs: TerrainInputValues): number => evaluateNode(node, inputs) as number

type RoundingOperator = 'round' | 'floor' | 'ceil'

const isRoundingOperator = (operator: MathNode['operator']): operator is RoundingOperator =>
  operator === 'round' || operator === 'floor' || operator === 'ceil'

const evaluateRounding = (operator: RoundingOperator, value: number): number => {
  switch (operator) {
    case 'round':
      // MapLibre rounds halves away from zero, unlike Math.round.
      return Math.sign(value) * Math.floor(Math.abs(value) + 0.5)
    case 'floor':
      return Math.floor(value)
    case 'ceil':
      return Math.ceil(value)
  }
}

const evaluateMath = (node: MathNode, inputs: TerrainInputValues): number => {
  const values = node.operands.map(operand => evaluateNumber(operand, inputs))

  if (isRoundingOperator(node.operator)) return evaluateRounding(node.operator, values[0]!)

  switch (node.operator) {
    case '+':
      return values.reduce((sum, value) => sum + value, 0)
    case '-':
      return values.length === 1 ? -values[0]! : values[0]! - values[1]!
    case '*':
      return values.reduce((product, value) => product * value, 1)
    case '/':
      return values[0]! / values[1]!
    case '%':
      return values[0]! % values[1]!
    case '^':
      return values[0]! ** values[1]!
    case 'min':
      return Math.min(...values)
    case 'max':
      return Math.max(...values)
    case 'abs':
      return Math.abs(values[0]!)
    case 'sqrt':
      return Math.sqrt(values[0]!)
    case 'sin':
      return Math.sin(values[0]!)
    case 'cos':
      return Math.cos(values[0]!)
  }

  throw new Error('TerrainStyle: unreachable expression node.')
}

const evaluateCompare = (node: CompareNode, inputs: TerrainInputValues): boolean => {
  const left = evaluateNumber(node.left, inputs)
  const right = evaluateNumber(node.right, inputs)

  switch (node.operator) {
    case '<':
      return left < right
    case '<=':
      return left <= right
    case '>':
      return left > right
    case '>=':
      return left >= right
    case '==':
      return left === right
    case '!=':
      return left !== right
  }

  throw new Error('TerrainStyle: unreachable expression node.')
}

const evaluateLogic = (node: LogicNode, inputs: TerrainInputValues): boolean => {
  const values = node.operands.map(operand => evaluateNode(operand, inputs) as boolean)

  if (node.operator === '!') return !(values[0] ?? false)

  return node.operator === 'all' ? values.every(Boolean) : values.some(Boolean)
}

const evaluateRgb = (node: RgbNode, inputs: TerrainInputValues): TerrainColor => {
  const channelUnit = (channel: TerrainExpressionNode): number => Math.min(Math.max(evaluateNumber(channel, inputs) / 255, 0), 1)

  return [channelUnit(node.channels[0]), channelUnit(node.channels[1]), channelUnit(node.channels[2])]
}

const evaluateCase = (node: CaseNode, inputs: TerrainInputValues): Value => {
  for (const [condition, output] of node.branches) if (evaluateNode(condition, inputs) as boolean) return evaluateNode(output, inputs)

  return evaluateNode(node.fallback, inputs)
}

const evaluateStep = (node: StepNode, inputs: TerrainInputValues): Value => {
  const x = evaluateNumber(node.input, inputs)
  let result = node.base

  for (const [stop, output] of node.stops) if (x >= stop) result = output

  return evaluateNode(result, inputs)
}

const evaluateInterpolate = (node: InterpolateNode, inputs: TerrainInputValues): Value => {
  const x = evaluateNumber(node.input, inputs)
  const { stops } = node

  if (x <= stops[0]![0]) return evaluateNode(stops[0]![1], inputs)

  for (let index = 0; index < stops.length - 1; index++) {
    const [low, lowOutput] = stops[index]!
    const [high, highOutput] = stops[index + 1]!

    if (x <= high) {
      return mixValues(evaluateNode(lowOutput, inputs), evaluateNode(highOutput, inputs), interpolationFactor(x, low, high, node.exponentialBase))
    }
  }

  return evaluateNode(stops.at(-1)![1], inputs)
}

const evaluateNode = (node: TerrainExpressionNode, inputs: TerrainInputValues): Value => {
  switch (node.kind) {
    case 'number':
    case 'boolean':
    case 'color':
      return node.value
    case 'input':
      return inputs[node.name]
    case 'math':
      return evaluateMath(node, inputs)
    case 'compare':
      return evaluateCompare(node, inputs)
    case 'logic':
      return evaluateLogic(node, inputs)
    case 'rgb':
      return evaluateRgb(node, inputs)
    case 'case':
      return evaluateCase(node, inputs)
    case 'step':
      return evaluateStep(node, inputs)
    case 'interpolate':
      return evaluateInterpolate(node, inputs)
  }

  throw new Error('TerrainStyle: unreachable expression node.')
}

/**
 * The value of an expression at given inputs, on the CPU, exactly as the terrain shader computes it: for legends,
 * tooltips ("what colour is 2500 m at 35°?") and tests. Colours come back as sRGB channels from 0 to 1.
 *
 * @example
 * import { evaluateTerrainExpression } from '@earthkit/terrain-style'
 *
 * const color = evaluateTerrainExpression(['interpolate', ['linear'], ['elevation'], 0, '#4f7f45', 2000, '#c4ad7e'], { elevation: 1000 })
 */
export const evaluateTerrainExpression = (
  expression: TerrainExpression | TerrainExpressionNode,
  inputs: Partial<TerrainInputValues>,
): number | boolean | TerrainColor => {
  const node = isParsedTerrainExpression(expression) ? expression : parseExpressionAt(expression, '')
  const values: TerrainInputValues = {
    elevation: 0,
    slope: 0,
    'slope-percent': Math.tan(((inputs.slope ?? 0) * Math.PI) / 180) * 100,
    aspect: 0,
    water: 0,
    ...inputs,
  }

  return evaluateNode(node, values)
}
