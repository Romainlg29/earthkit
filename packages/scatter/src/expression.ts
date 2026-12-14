/**
 * A MapLibre-style expression giving one value per object, as JSON: a number, a `[minimum, maximum]` range picked at
 * random per object, or an array whose first item names the operator, such as
 * `['interpolate', ['linear'], ['elevation'], 500, 1.3, 2000, 0.6]`. Expressions are plain data, so they run in the
 * placement worker.
 */
export type ScatterExpression = number | boolean | string | readonly ScatterExpression[]

/**
 * What an expression reads about the place of each object: `['elevation']` (metres above the WGS84 ellipsoid),
 * `['slope']` (degrees, 0 flat to 90 vertical), `['aspect']` (the compass direction the ground faces downhill, degrees
 * clockwise from north, 0 on flat ground), `['longitude']` and `['latitude']` (degrees) and `['weight']` (the density
 * map's weight at the object, 0 to 1, or the procedural patches'). `['random']` and `['get', name]` are described on
 * `ScatterExpressionContext`.
 */
export const SCATTER_INPUTS = ['elevation', 'slope', 'aspect', 'longitude', 'latitude', 'weight'] as const
/**
 * One of the `SCATTER_INPUTS`: the name an expression reads as `[name]`.
 */
export type ScatterInput = (typeof SCATTER_INPUTS)[number]

/** The place of one object, for an expression. `random(salt)` is the object's random number for a salt, 0 to 1. */
export interface ScatterExpressionContext {
  elevation: number
  slope: number
  aspect: number
  longitude: number
  latitude: number
  weight: number
  /**
   * `['random']`: 0 to 1, fixed per object and different for each setting; `['random', key]` gives the same value
   * wherever the same whole-number key is used, to tie settings together (a taller object also wider).
   */
  random: (salt: number) => number
  /**
   * `['get', name]`: the density map's number `name` at the object, such as a property of the map feature it stands in
   * (`ScatterFeatureMap`'s `properties`); 0 where the map gives none, or without a map.
   */
  get: (name: string) => number
}

/** An expression compiled to a function of the context. */
export type CompiledScatterExpression = (context: ScatterExpressionContext) => number

type Value = number | boolean | string
type Evaluator = (context: ScatterExpressionContext) => Value
type ValueType = 'number' | 'boolean' | 'string'

interface Compiled {
  type: ValueType
  evaluate: Evaluator
}

const MATH_UNARY: Record<string, (value: number) => number> = {
  abs: Math.abs,
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  ln: Math.log,
}
const MATH_BINARY: Record<string, (left: number, right: number) => number> = {
  '/': (left, right) => left / right,
  '%': (left, right) => left % right,
  '^': (left, right) => left ** right,
}
const COMPARISONS: Record<string, (left: Value, right: Value) => boolean> = {
  '<': (left, right) => left < right,
  '<=': (left, right) => left <= right,
  '>': (left, right) => left > right,
  '>=': (left, right) => left >= right,
  '==': (left, right) => left === right,
  '!=': (left, right) => left !== right,
}

const SUPPORTED = `a number, [minimum, maximum], inputs ${SCATTER_INPUTS.map(name => `["${name}"]`).join(', ')}, ["random"], ["random", key], ["get", name]; operators + - * / % ^ min max ${Object.keys(MATH_UNARY).join(' ')} ${Object.keys(COMPARISONS).join(' ')} all any ! case match step interpolate`

/** Added to the key of `['random', key]`, so an app's keys never meet the random numbers placement draws itself. */
const APP_RANDOM_SALT = 1_000_000

class ScatterExpressionError extends Error {
  constructor(setting: string, message: string, path: string) {
    super(`Scatter: \`${setting}\` ${message} (at ${path === '' ? 'the root' : path}); it takes ${SUPPORTED}.`)
    this.name = 'ScatterExpressionError'
  }
}

/** Where `input` lies between two interpolation stops, as MapLibre computes it. */
const interpolationFactor = (input: number, low: number, high: number, exponentialBase: number): number => {
  const difference = high - low

  if (difference === 0) return 0

  // Clamped first (the factor is monotonic), so metres of input cannot overflow the powers.
  const progress = Math.min(Math.max(input - low, Math.min(0, difference)), Math.max(0, difference))

  if (exponentialBase === 1) return Math.min(1, Math.max(0, progress / difference))

  const logarithm = Math.log(exponentialBase)
  // (b^p - 1) / (b^d - 1), written so that no power exceeds 1.
  const factor =
    difference * logarithm > 0
      ? (Math.exp((progress - difference) * logarithm) - Math.exp(-difference * logarithm)) / -Math.expm1(-difference * logarithm)
      : Math.expm1(progress * logarithm) / Math.expm1(difference * logarithm)

  return Math.min(1, Math.max(0, factor))
}

/** The base of an `["linear"]` (1) or `["exponential", base]` interpolation; null for anything else. */
const interpolationBase = (interpolation: unknown): number | null => {
  if (!Array.isArray(interpolation)) return null

  if (interpolation[0] === 'linear' && interpolation.length === 1) return 1

  if (interpolation[0] === 'exponential' && interpolation.length === 2 && typeof interpolation[1] === 'number' && interpolation[1] > 0) {
    return interpolation[1]
  }

  return null
}

/** An operator with its operands, and where it sits in the setting's expression. */
interface Call {
  operator: string
  operands: readonly ScatterExpression[]
  path: string
}

type Stop = [number, Compiled]
type CallCompiler = (compiler: ExpressionCompiler, call: Call) => Compiled

/** Compiles one setting's expression, failing with an error that names the setting and the place in the expression. */
class ExpressionCompiler {
  constructor(
    protected readonly setting: string,
    readonly randomKey: number,
  ) {}

  fail(message: string, path: string): never {
    throw new ScatterExpressionError(this.setting, message, path)
  }

  expect(node: Compiled, type: ValueType, path: string, what: string): Compiled {
    if (node.type !== type) this.fail(`${what} must be a ${type}, got a ${node.type}`, path)

    return node
  }

  compile(value: ScatterExpression, path: string): Compiled {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) this.fail(`${value} is not a finite number`, path)

      return { type: 'number', evaluate: () => value }
    }

    if (typeof value === 'boolean') return { type: 'boolean', evaluate: () => value }

    if (typeof value === 'string') return { type: 'string', evaluate: () => value }

    if (!Array.isArray(value) || value.length === 0) return this.fail('must be a number, a [minimum, maximum] range or an expression array', path)

    // A range: picked at random per object.
    if (typeof value[0] === 'number') return this.compileRange(value, path)

    const [operator, ...operands] = value as unknown as readonly [string, ...ScatterExpression[]]

    if (typeof operator !== 'string') return this.fail('an expression array must start with its operator, such as ["slope"]', path)

    return this.compileCall({ operator, operands, path })
  }

  /** The operand at `index`, compiled. */
  child(call: Call, index: number): Compiled {
    return this.compile(call.operands[index]!, `${call.path}[${index + 1}]`)
  }

  /** The operand at `index`, which must give a number. */
  number(call: Call, index: number, what: string): Evaluator {
    return this.expect(this.child(call, index), 'number', `${call.path}[${index + 1}]`, what).evaluate
  }

  arity(call: Call, count: number): void {
    const { operator, operands, path } = call

    if (operands.length !== count) this.fail(`"${operator}" takes ${count} argument${count === 1 ? '' : 's'}, got ${operands.length}`, path)
  }

  /** The type every output shares, failing when they differ. */
  sameType(nodes: readonly Compiled[], call: Call): ValueType {
    const type = nodes[0]!.type

    for (const node of nodes) if (node.type !== type) this.fail(`the outputs of "${call.operator}" must all be ${type}s, got a ${node.type} too`, call.path)

    return type
  }

  /** The stop, output pairs from operand `start` on: literal stops that increase. */
  parseStops(call: Call, start: number): Stop[] {
    const { operator, operands, path } = call
    const stops: Stop[] = []

    for (let index = start; index < operands.length; index += 2) {
      const stop = operands[index]

      if (typeof stop !== 'number' || !Number.isFinite(stop)) this.fail(`the stops of "${operator}" must be literal numbers`, `${path}[${index + 1}]`)

      if (stops.length > 0 && (stop as number) <= stops.at(-1)![0]) {
        this.fail(`the stops of "${operator}" must increase: ${String(stop)} follows ${stops.at(-1)![0]}`, `${path}[${index + 1}]`)
      }

      stops.push([stop as number, this.compile(operands[index + 1]!, `${path}[${index + 2}]`)])
    }

    return stops
  }

  protected compileRange(value: readonly ScatterExpression[], path: string): Compiled {
    if (value.length !== 2 || typeof value[1] !== 'number' || !((value[0] as number) <= value[1])) {
      return this.fail(`a range must be [minimum, maximum] with the minimum no larger, got ${JSON.stringify(value)}`, path)
    }

    const minimum = value[0] as number
    const maximum = value[1]
    const { randomKey } = this

    return { type: 'number', evaluate: context => minimum + (maximum - minimum) * context.random(randomKey) }
  }

  protected compileCall(call: Call): Compiled {
    const { operator } = call

    if ((SCATTER_INPUTS as readonly string[]).includes(operator)) {
      this.arity(call, 0)
      const name = operator as ScatterInput

      return { type: 'number', evaluate: context => context[name] }
    }

    const compileOperator = OPERATORS.get(operator)

    if (compileOperator !== undefined) return compileOperator(this, call)

    const binary = MATH_BINARY[operator]

    if (binary !== undefined) return compileBinary(this, call, binary)

    const unary = MATH_UNARY[operator]

    if (unary !== undefined) {
      this.arity(call, 1)
      const operand = this.number(call, 0, `the argument of "${operator}"`)

      return { type: 'number', evaluate: context => unary(operand(context) as number) }
    }

    const comparison = COMPARISONS[operator]

    if (comparison !== undefined) return compileComparison(this, call, comparison)

    return this.fail(`has an unknown operator "${operator}"`, call.path)
  }
}

const compileGet: CallCompiler = (compiler, call) => {
  compiler.arity(call, 1)
  const name = call.operands[0]

  if (typeof name !== 'string') return compiler.fail('the name of "get" must be a literal string, such as ["get", "height"]', `${call.path}[1]`)

  return { type: 'number', evaluate: context => context.get(name) }
}

const compileRandom: CallCompiler = (compiler, call) => {
  const { operands, path } = call

  if (operands.length > 1) compiler.fail('"random" takes no argument, or one whole-number key', path)

  const key = operands.length === 0 ? compiler.randomKey : operands[0]

  if (typeof key !== 'number' || !Number.isInteger(key)) return compiler.fail('the key of "random" must be a literal whole number', `${path}[1]`)

  const salt = operands.length === 0 ? compiler.randomKey : APP_RANDOM_SALT + (key as number)

  return { type: 'number', evaluate: context => context.random(salt) }
}

const add = (left: number, right: number): number => left + right
const multiply = (left: number, right: number): number => left * right
const REDUCERS = new Map<string, (left: number, right: number) => number>([
  ['+', add],
  ['*', multiply],
  ['min', Math.min],
  ['max', Math.max],
])

const compileReduction: CallCompiler = (compiler, call) => {
  const { operator, operands, path } = call

  if (operands.length < 2) compiler.fail(`"${operator}" takes 2 or more arguments, got ${operands.length}`, path)

  const values = operands.map((_operand, index) => compiler.number(call, index, `an argument of "${operator}"`))
  const reduce = REDUCERS.get(operator)!

  return {
    type: 'number',
    evaluate: context => {
      let result = values[0]!(context) as number

      for (let index = 1; index < values.length; index++) result = reduce(result, values[index]!(context) as number)

      return result
    },
  }
}

const compileMinus: CallCompiler = (compiler, call) => {
  if (call.operands.length === 1) {
    const operand = compiler.number(call, 0, 'the argument of "-"')

    return { type: 'number', evaluate: context => -(operand(context) as number) }
  }

  compiler.arity(call, 2)
  const left = compiler.number(call, 0, 'the left side of "-"')
  const right = compiler.number(call, 1, 'the right side of "-"')

  return { type: 'number', evaluate: context => (left(context) as number) - (right(context) as number) }
}

const compileBinary = (compiler: ExpressionCompiler, call: Call, binary: (left: number, right: number) => number): Compiled => {
  compiler.arity(call, 2)
  const left = compiler.number(call, 0, `the left side of "${call.operator}"`)
  const right = compiler.number(call, 1, `the right side of "${call.operator}"`)

  return { type: 'number', evaluate: context => binary(left(context) as number, right(context) as number) }
}

const compileComparison = (compiler: ExpressionCompiler, call: Call, comparison: (left: Value, right: Value) => boolean): Compiled => {
  const { operator, path } = call

  compiler.arity(call, 2)
  const left = compiler.child(call, 0)
  const right = compiler.child(call, 1)

  if (left.type !== right.type) compiler.fail(`both sides of "${operator}" must have the same type, got a ${left.type} and a ${right.type}`, path)

  if (left.type === 'boolean' && operator !== '==' && operator !== '!=') compiler.fail(`"${operator}" compares numbers or strings, not booleans`, path)

  return { type: 'boolean', evaluate: context => comparison(left.evaluate(context), right.evaluate(context)) }
}

const compileAllOrAny: CallCompiler = (compiler, call) => {
  const { operator, operands, path } = call

  if (operands.length === 0) compiler.fail(`"${operator}" takes 1 or more conditions`, path)

  const conditions = operands.map(
    (_operand, index) => compiler.expect(compiler.child(call, index), 'boolean', `${path}[${index + 1}]`, `a condition of "${operator}"`).evaluate,
  )

  return operator === 'all'
    ? { type: 'boolean', evaluate: context => conditions.every(condition => condition(context) === true) }
    : { type: 'boolean', evaluate: context => conditions.some(condition => condition(context) === true) }
}

const compileNot: CallCompiler = (compiler, call) => {
  compiler.arity(call, 1)
  const condition = compiler.expect(compiler.child(call, 0), 'boolean', `${call.path}[1]`, 'the condition of "!"').evaluate

  return { type: 'boolean', evaluate: context => condition(context) !== true }
}

const compileCase: CallCompiler = (compiler, call) => {
  const { operands, path } = call

  if (operands.length < 3 || operands.length % 2 === 0) {
    compiler.fail('"case" takes condition, output pairs and a fallback: ["case", condition, output, …, fallback]', path)
  }

  const conditions: Evaluator[] = []
  const outputs: Compiled[] = []

  for (let index = 0; index < operands.length - 1; index += 2) {
    conditions.push(compiler.expect(compiler.child(call, index), 'boolean', `${path}[${index + 1}]`, 'a condition of "case"').evaluate)
    outputs.push(compiler.child(call, index + 1))
  }

  const fallback = compiler.child(call, operands.length - 1)
  const type = compiler.sameType([...outputs, fallback], call)

  return {
    type,
    evaluate: context => {
      for (let index = 0; index < conditions.length; index++) if (conditions[index]!(context) === true) return outputs[index]!.evaluate(context)

      return fallback.evaluate(context)
    },
  }
}

/** Adds one label of a `match` to its table, failing on a label of the wrong type or one seen before. */
const addMatchLabel = (
  compiler: ExpressionCompiler,
  table: Map<Value, Compiled>,
  label: unknown,
  at: { input: Compiled; output: Compiled; path: string },
): void => {
  if (typeof label !== 'number' && typeof label !== 'string') compiler.fail('the labels of "match" must be literal numbers or strings', at.path)

  if (at.input.type !== typeof label) compiler.fail(`the labels of "match" must be ${at.input.type}s, like its input, got ${JSON.stringify(label)}`, at.path)

  if (table.has(label as Value)) compiler.fail(`the label ${JSON.stringify(label)} of "match" appears twice`, at.path)

  table.set(label as Value, at.output)
}

const compileMatch: CallCompiler = (compiler, call) => {
  const { operands, path } = call

  if (operands.length < 4 || operands.length % 2 !== 0) {
    compiler.fail('"match" takes an input, label, output pairs and a fallback: ["match", input, label, output, …, fallback]', path)
  }

  const input = compiler.child(call, 0)
  const table = new Map<Value, Compiled>()
  const outputs: Compiled[] = []

  for (let index = 1; index < operands.length - 1; index += 2) {
    const labels = operands[index]!
    const output = compiler.child(call, index + 1)
    const at = { input, output, path: `${path}[${index + 1}]` }

    outputs.push(output)
    for (const label of Array.isArray(labels) ? labels : [labels]) addMatchLabel(compiler, table, label, at)
  }

  const fallback = compiler.child(call, operands.length - 1)
  const type = compiler.sameType([...outputs, fallback], call)

  return { type, evaluate: context => (table.get(input.evaluate(context)) ?? fallback).evaluate(context) }
}

const compileStep: CallCompiler = (compiler, call) => {
  if (call.operands.length < 2 || call.operands.length % 2 !== 0) {
    compiler.fail('"step" takes an input, a base output, then stop, output pairs: ["step", ["elevation"], base, 1000, output, …]', call.path)
  }

  const input = compiler.number(call, 0, 'the input of "step"')
  const base = compiler.child(call, 1)
  const stops = compiler.parseStops(call, 2)
  const type = compiler.sameType([base, ...stops.map(stop => stop[1])], call)

  return {
    type,
    evaluate: context => {
      const value = input(context) as number
      let result = base

      for (const [stop, output] of stops) if (value >= stop) result = output

      return result.evaluate(context)
    },
  }
}

/** An `interpolate`'s value at an input, between the stops around it (held at the first and last). */
const interpolateStops = (stops: readonly Stop[], exponentialBase: number, value: number, context: ScatterExpressionContext): number => {
  if (value <= stops[0]![0]) return stops[0]![1].evaluate(context) as number

  for (let index = 0; index < stops.length - 1; index++) {
    const [low, lowOutput] = stops[index]!
    const [high, highOutput] = stops[index + 1]!

    if (value <= high) {
      const lowValue = lowOutput.evaluate(context) as number

      return lowValue + ((highOutput.evaluate(context) as number) - lowValue) * interpolationFactor(value, low, high, exponentialBase)
    }
  }

  return stops.at(-1)![1].evaluate(context) as number
}

const compileInterpolate: CallCompiler = (compiler, call) => {
  const { operands, path } = call
  const exponentialBase = interpolationBase(operands[0]) ?? compiler.fail('"interpolate" takes ["linear"] or ["exponential", base] first', `${path}[1]`)

  if (operands.length < 4 || operands.length % 2 !== 0) {
    compiler.fail(
      '"interpolate" takes an interpolation, an input, then stop, output pairs: ["interpolate", ["linear"], ["elevation"], 0, output, 3000, output]',
      path,
    )
  }

  const input = compiler.number(call, 1, 'the input of "interpolate"')
  const stops = compiler.parseStops(call, 2)

  for (let index = 0; index < stops.length; index++) compiler.expect(stops[index]![1], 'number', `${path}[${4 + index * 2}]`, 'an output of "interpolate"')

  return { type: 'number', evaluate: context => interpolateStops(stops, exponentialBase, input(context) as number, context) }
}

/** The operators compiled by name (the math and comparison tables hold the rest). */
const OPERATORS = new Map<string, CallCompiler>([
  ['get', compileGet],
  ['random', compileRandom],
  ['+', compileReduction],
  ['*', compileReduction],
  ['min', compileReduction],
  ['max', compileReduction],
  ['-', compileMinus],
  ['all', compileAllOrAny],
  ['any', compileAllOrAny],
  ['!', compileNot],
  ['case', compileCase],
  ['match', compileMatch],
  ['step', compileStep],
  ['interpolate', compileInterpolate],
])

/**
 * Compiles a setting's expression, throwing an error that names the setting, the place in the expression and the fix.
 * `randomKey` is the salt `['random']` (and a `[minimum, maximum]` range) reads for this setting.
 * @example
 * import { compileScatterExpression } from '@earthkit/scatter'
 *
 * // Smaller higher up, still varied per object.
 * const scale = compileScatterExpression(['*', ['interpolate', ['linear'], ['elevation'], 500, 1.2, 2000, 0.6], [0.8, 1.2]], 'scale', 1)
 * const factor = scale({ elevation: 1200, slope: 10, aspect: 0, longitude: 10, latitude: 50, weight: 1, random: () => 0.5, get: () => 0 })
 */
export const compileScatterExpression = (expression: ScatterExpression, setting: string, randomKey: number): CompiledScatterExpression => {
  const compiler = new ExpressionCompiler(setting, randomKey)
  const root = compiler.compile(expression, '')

  if (root.type !== 'number') compiler.fail(`must give a number, but gives a ${root.type}`, '')

  const evaluate = root.evaluate as (context: ScatterExpressionContext) => number

  return context => {
    const value = evaluate(context)

    return Number.isFinite(value) ? value : 0
  }
}
