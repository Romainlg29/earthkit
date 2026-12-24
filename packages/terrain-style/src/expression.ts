import { Color } from 'three'

/**
 * A MapLibre-style expression over the ground's elevation, slope and aspect, as JSON: a number, a CSS colour string,
 * or an array whose first item names the operator. For example
 * `['case', ['>', ['slope'], 30], '#8a8580', ['>=', ['elevation'], 3000], '#ffffff', '#4f7f45']`.
 */
export type TerrainExpression = number | string | boolean | readonly TerrainExpression[]

/**
 * The inputs an expression reads, per pixel of the terrain:
 * - `['elevation']`: metres above the WGS84 ellipsoid, as loaded (the terrain's exaggeration does not scale it).
 * - `['slope']`: degrees, 0 flat to 90 vertical. `['slope-percent']`: the grade, 100 at 45°.
 * - `['aspect']`: the compass direction the ground faces downhill, in degrees clockwise from north (0 to 360); 0 on
 *   flat ground.
 * - `['water']`: 1 on sea and lakes, 0 on land, between along coasts (`terrainWaterMask`: from the terrain source).
 */
export const TERRAIN_INPUTS = ['elevation', 'slope', 'slope-percent', 'aspect', 'water'] as const
/**
 * One of the inputs an expression reads per pixel (`TERRAIN_INPUTS`).
 */
export type TerrainInput = (typeof TERRAIN_INPUTS)[number]

/** Values of the inputs, for `evaluateTerrainExpression`. */
export type TerrainInputValues = Readonly<Record<TerrainInput, number>>

/**
 * The type an expression gives: a number, an sRGB colour or a boolean.
 */
export type TerrainValueType = 'number' | 'color' | 'boolean'

/** An sRGB colour, each channel from 0 to 1. */
export type TerrainColor = readonly [red: number, green: number, blue: number]

const MATH_OPERATORS = ['+', '-', '*', '/', '%', 'min', 'max', 'abs', '^', 'sqrt', 'sin', 'cos', 'round', 'floor', 'ceil'] as const
const COMPARISON_OPERATORS = ['<', '<=', '>', '>=', '==', '!='] as const

type MathOperator = (typeof MATH_OPERATORS)[number]
type ComparisonOperator = (typeof COMPARISON_OPERATORS)[number]

/** A parsed, type-checked expression: what `compileTerrainExpression` and `evaluateTerrainExpression` walk. */
export type TerrainExpressionNode =
  | { readonly kind: 'number'; readonly type: 'number'; readonly value: number }
  | { readonly kind: 'boolean'; readonly type: 'boolean'; readonly value: boolean }
  | { readonly kind: 'color'; readonly type: 'color'; readonly value: TerrainColor }
  | { readonly kind: 'input'; readonly type: 'number'; readonly name: TerrainInput }
  | { readonly kind: 'math'; readonly type: 'number'; readonly operator: MathOperator; readonly operands: readonly TerrainExpressionNode[] }
  | {
      readonly kind: 'compare'
      readonly type: 'boolean'
      readonly operator: ComparisonOperator
      readonly left: TerrainExpressionNode
      readonly right: TerrainExpressionNode
    }
  | { readonly kind: 'logic'; readonly type: 'boolean'; readonly operator: 'all' | 'any' | '!'; readonly operands: readonly TerrainExpressionNode[] }
  | { readonly kind: 'rgb'; readonly type: 'color'; readonly channels: readonly [TerrainExpressionNode, TerrainExpressionNode, TerrainExpressionNode] }
  | {
      readonly kind: 'case'
      readonly type: 'number' | 'color'
      readonly branches: readonly (readonly [TerrainExpressionNode, TerrainExpressionNode])[]
      readonly fallback: TerrainExpressionNode
    }
  | {
      readonly kind: 'step'
      readonly type: 'number' | 'color'
      readonly input: TerrainExpressionNode
      readonly base: TerrainExpressionNode
      readonly stops: readonly (readonly [number, TerrainExpressionNode])[]
    }
  | {
      readonly kind: 'interpolate'
      readonly type: 'number' | 'color'
      /** 1 for `['linear']`, the base of `['exponential', base]` otherwise. */
      readonly exponentialBase: number
      readonly input: TerrainExpressionNode
      readonly stops: readonly (readonly [number, TerrainExpressionNode])[]
    }

const SUPPORTED = `inputs ${TERRAIN_INPUTS.map(name => `["${name}"]`).join(', ')}; operators step, interpolate, case, all, any, !, ${COMPARISON_OPERATORS.join(' ')}, ${MATH_OPERATORS.join(' ')}, rgb`

class TerrainExpressionError extends Error {
  constructor(message: string, path: string) {
    super(`TerrainStyle: ${message} (at ${path === '' ? 'the root' : path}).`)
    this.name = 'TerrainExpressionError'
  }
}

const scratchColor = new Color()
const scratchRgb = new Color()

const parseColor = (text: string, path: string): TerrainColor => {
  // three's parser warns and leaves the colour unchanged on an unknown string: detect that with two starting values.
  // A bare word must be a CSS colour name, not an inherited property of three's name table ("constructor").
  const isName = /^[a-z]+$/i.test(text)
  const warn = console.warn

  console.warn = () => {}
  try {
    const first = scratchColor.setRGB(0, 0, 0).setStyle(text, 'srgb').getHex()
    const second = scratchColor.setRGB(1, 1, 1).setStyle(text, 'srgb').getHex()

    if (first !== second || (isName && !Object.hasOwn(Color.NAMES, text.toLowerCase()))) {
      throw new TerrainExpressionError(
        `"${text}" is not a colour: use a CSS colour such as "#4f7f45", "rgb(79, 127, 69)" or "white"${path === '' ? ', or a preset name (alpine, atlas, desert, monochrome, slope-classes)' : ''}`,
        path,
      )
    }
  } finally {
    console.warn = warn
  }

  scratchColor.setStyle(text, 'srgb')
  // getRGB in sRGB, since setStyle converted to linear working space.
  scratchColor.getRGB(scratchRgb, 'srgb')

  return [scratchRgb.r, scratchRgb.g, scratchRgb.b]
}

const expectType = (node: TerrainExpressionNode, types: readonly TerrainValueType[], path: string, what: string): void => {
  if (!types.includes(node.type)) throw new TerrainExpressionError(`${what} must be ${types.join(' or ')}, got ${node.type}`, path)
}

/** The outputs of a `case`, `step` or `interpolate` must share one type: number or colour. */
const outputType = (nodes: readonly TerrainExpressionNode[], path: string, operator: string): 'number' | 'color' => {
  const first = nodes[0]!

  if (first.type === 'boolean') throw new TerrainExpressionError(`the outputs of "${operator}" must be numbers or colours, got a boolean`, path)

  for (const node of nodes) {
    if (node.type !== first.type) throw new TerrainExpressionError(`the outputs of "${operator}" must all be ${first.type}s, got a ${node.type} too`, path)
  }

  return first.type
}

const checkArity = (operator: string, expectedCount: number, actualCount: number, path: string): void => {
  if (actualCount !== expectedCount) {
    throw new TerrainExpressionError(`"${operator}" takes ${expectedCount} argument${expectedCount === 1 ? '' : 's'}, got ${actualCount}`, path)
  }
}

/** `operands` are the expression's items from index 1, so a child at `index` sits at path index + 1. */
const parseChild = (operands: readonly TerrainExpression[], index: number, path: string): TerrainExpressionNode =>
  parseExpressionAt(operands[index]!, `${path}[${index + 1}]`)

const parseChildren = (operands: readonly TerrainExpression[], path: string): TerrainExpressionNode[] =>
  operands.map((_operand, index) => parseChild(operands, index, path))

/** `items` are the operator's operands: the expression's items from index 1, so a path adds one. */
const parseStops = (items: readonly TerrainExpression[], start: number, path: string, operator: string): [number, TerrainExpressionNode][] => {
  const stops: [number, TerrainExpressionNode][] = []

  for (let index = start; index < items.length; index += 2) {
    const stop = items[index]

    if (typeof stop !== 'number' || !Number.isFinite(stop)) {
      throw new TerrainExpressionError(`the stops of "${operator}" must be literal numbers`, `${path}[${index + 1}]`)
    }

    if (stops.length > 0 && stop <= stops.at(-1)![0]) {
      throw new TerrainExpressionError(`the stops of "${operator}" must increase: ${stop} follows ${stops.at(-1)![0]}`, `${path}[${index + 1}]`)
    }

    if (index + 1 >= items.length) throw new TerrainExpressionError(`stop ${stop} of "${operator}" has no output after it`, path)

    stops.push([stop, parseExpressionAt(items[index + 1]!, `${path}[${index + 2}]`)])
  }

  return stops
}

const UNARY_MATH_OPERATORS = new Set<string>(['abs', 'sqrt', 'sin', 'cos', 'round', 'floor', 'ceil'])
const VARIADIC_MATH_OPERATORS = new Set<string>(['+', '*', 'min', 'max'])

const checkMathArity = (operator: MathOperator, operandCount: number, path: string): void => {
  if (UNARY_MATH_OPERATORS.has(operator)) checkArity(operator, 1, operandCount, path)
  else if (operator === '-') {
    if (operandCount !== 1) checkArity(operator, 2, operandCount, path)
  } else if (VARIADIC_MATH_OPERATORS.has(operator)) {
    if (operandCount < 2) throw new TerrainExpressionError(`"${operator}" takes 2 or more arguments, got ${operandCount}`, path)
  } else checkArity(operator, 2, operandCount, path)
}

const parseMath = (operator: MathOperator, operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  checkMathArity(operator, operands.length, path)

  const parsed = parseChildren(operands, path)

  parsed.forEach((node, index) => expectType(node, ['number'], `${path}[${index + 1}]`, `an argument of "${operator}"`))

  return { kind: 'math', type: 'number', operator, operands: parsed }
}

const parseComparison = (operator: ComparisonOperator, operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  checkArity(operator, 2, operands.length, path)
  const left = parseChild(operands, 0, path)
  const right = parseChild(operands, 1, path)

  expectType(left, ['number'], `${path}[1]`, `the left side of "${operator}"`)
  expectType(right, ['number'], `${path}[2]`, `the right side of "${operator}"`)

  return { kind: 'compare', type: 'boolean', operator, left, right }
}

const parseLogic = (operator: 'all' | 'any' | '!', operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  if (operator === '!') checkArity(operator, 1, operands.length, path)
  else if (operands.length === 0) throw new TerrainExpressionError(`"${operator}" takes 1 or more conditions`, path)

  const parsed = parseChildren(operands, path)

  parsed.forEach((node, index) => expectType(node, ['boolean'], `${path}[${index + 1}]`, `a condition of "${operator}"`))

  return { kind: 'logic', type: 'boolean', operator, operands: parsed }
}

const parseRgb = (operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  checkArity('rgb', 3, operands.length, path)
  const channels = [parseChild(operands, 0, path), parseChild(operands, 1, path), parseChild(operands, 2, path)] as const

  channels.forEach((node, index) => expectType(node, ['number'], `${path}[${index + 1}]`, 'a channel of "rgb" (0 to 255)'))

  return { kind: 'rgb', type: 'color', channels }
}

const parseCase = (operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  if (operands.length < 3 || operands.length % 2 === 0) {
    throw new TerrainExpressionError('"case" takes condition, output pairs and a fallback: ["case", condition, output, …, fallback]', path)
  }

  const branches: [TerrainExpressionNode, TerrainExpressionNode][] = []

  for (let index = 0; index < operands.length - 1; index += 2) {
    const condition = parseChild(operands, index, path)

    expectType(condition, ['boolean'], `${path}[${index + 1}]`, 'a condition of "case"')
    branches.push([condition, parseChild(operands, index + 1, path)])
  }

  const fallback = parseChild(operands, operands.length - 1, path)
  const type = outputType([...branches.map(([, output]) => output), fallback], path, 'case')

  return { kind: 'case', type, branches, fallback }
}

const parseStep = (operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  if (operands.length < 2 || operands.length % 2 !== 0) {
    throw new TerrainExpressionError('"step" takes an input, a base output, then stop, output pairs: ["step", ["elevation"], base, 1000, output, …]', path)
  }

  const input = parseChild(operands, 0, path)

  expectType(input, ['number'], `${path}[1]`, 'the input of "step"')
  const base = parseChild(operands, 1, path)
  const stops = parseStops(operands, 2, path, 'step')
  const type = outputType([base, ...stops.map(([, output]) => output)], path, 'step')

  return { kind: 'step', type, input, base, stops }
}

/** The exponential base of an `interpolate` expression's first item: 1 for linear. */
const parseInterpolation = (interpolation: TerrainExpression | undefined, path: string): number => {
  if (Array.isArray(interpolation) && interpolation[0] === 'linear' && interpolation.length === 1) return 1

  if (
    Array.isArray(interpolation) &&
    interpolation[0] === 'exponential' &&
    interpolation.length === 2 &&
    typeof interpolation[1] === 'number' &&
    interpolation[1] > 0
  ) {
    return interpolation[1]
  }

  throw new TerrainExpressionError('"interpolate" takes ["linear"] or ["exponential", base] first (cubic-bezier is not supported)', `${path}[1]`)
}

const parseInterpolate = (operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  const exponentialBase = parseInterpolation(operands[0], path)

  if (operands.length < 4 || operands.length % 2 !== 0) {
    throw new TerrainExpressionError(
      '"interpolate" takes an interpolation, an input, then stop, output pairs: ["interpolate", ["linear"], ["elevation"], 0, output, 3000, output]',
      path,
    )
  }

  const input = parseChild(operands, 1, path)

  expectType(input, ['number'], `${path}[2]`, 'the input of "interpolate"')
  const stops = parseStops(operands, 2, path, 'interpolate')
  const type = outputType(
    stops.map(([, output]) => output),
    path,
    'interpolate',
  )

  return { kind: 'interpolate', type, exponentialBase, input, stops }
}

const parseOperator = (operator: string, operands: readonly TerrainExpression[], path: string): TerrainExpressionNode => {
  if ((TERRAIN_INPUTS as readonly string[]).includes(operator)) {
    checkArity(operator, 0, operands.length, path)

    return { kind: 'input', type: 'number', name: operator as TerrainInput }
  }

  if ((MATH_OPERATORS as readonly string[]).includes(operator)) return parseMath(operator as MathOperator, operands, path)

  if ((COMPARISON_OPERATORS as readonly string[]).includes(operator)) {
    return parseComparison(operator as ComparisonOperator, operands, path)
  }

  switch (operator) {
    case 'all':
    case 'any':
    case '!':
      return parseLogic(operator, operands, path)
    case 'rgb':
      return parseRgb(operands, path)
    case 'case':
      return parseCase(operands, path)
    case 'step':
      return parseStep(operands, path)
    case 'interpolate':
      return parseInterpolate(operands, path)
    default:
      throw new TerrainExpressionError(`unknown operator "${operator}"; supported: ${SUPPORTED}`, path)
  }
}

/**
 * Parses one expression (a number, a boolean, a colour string or an operator array) into its typed node, recursing into the
 * operands. `path` is the location (`[2][1]`) that an error names.
 *
 * @internal
 */
export const parseExpressionAt = (expression: TerrainExpression, path: string): TerrainExpressionNode => {
  if (typeof expression === 'number') {
    if (!Number.isFinite(expression)) throw new TerrainExpressionError(`${expression} is not a finite number`, path)

    return { kind: 'number', type: 'number', value: expression }
  }

  if (typeof expression === 'boolean') return { kind: 'boolean', type: 'boolean', value: expression }

  if (typeof expression === 'string') return { kind: 'color', type: 'color', value: parseColor(expression, path) }

  if (!Array.isArray(expression) || expression.length === 0 || typeof expression[0] !== 'string') {
    throw new TerrainExpressionError(`expected a number, a colour string or an expression array such as ["elevation"]; supported: ${SUPPORTED}`, path)
  }

  const [operator, ...operands] = expression as [string, ...TerrainExpression[]]

  return parseOperator(operator, operands, path)
}

/**
 * Parses and type-checks an expression. Throws, stating the fix, on an unknown operator, a wrong argument count or
 * type, stops that do not increase, or a string that is not a colour. `expectedType` is the type the result must have.
 *
 * @example
 * import { parseTerrainExpression } from '@earthkit/terrain-style'
 *
 * const node = parseTerrainExpression(['interpolate', ['linear'], ['elevation'], 0, '#4f7f45', 2000, '#c4ad7e'])
 * console.log(node.type)
 */
export const parseTerrainExpression = (expression: TerrainExpression, expectedType: 'number' | 'color' = 'color'): TerrainExpressionNode => {
  const node = parseExpressionAt(expression, '')

  if (node.type !== expectedType) {
    throw new TerrainExpressionError(`the expression must give a ${expectedType}, but it gives a ${node.type}`, '')
  }

  return node
}

/**
 * Internal: whether an expression is already parsed (a `TerrainExpressionNode`) rather than a raw array or string, so it is not parsed twice.
 *
 * @example
 * // no-check
 * if (isParsedTerrainExpression(expression)) console.log(expression.type)
 */
export const isParsedTerrainExpression = (expression: TerrainExpression | TerrainExpressionNode): expression is TerrainExpressionNode => {
  return typeof expression === 'object' && expression !== null && !Array.isArray(expression) && 'kind' in expression
}
