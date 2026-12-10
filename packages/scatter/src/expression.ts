/**
 * A MapLibre-style expression giving one value per object, as JSON: a number, a `[minimum, maximum]` range picked at
 * random per object, or an array whose first item names the operator, such as
 * `['interpolate', ['linear'], ['elevation'], 500, 1.3, 2000, 0.6]`. Expressions are plain data, so they run in the
 * placement worker.
 */
export type ScatterExpression = number | boolean | string | readonly ScatterExpression[]

/**
 * What an expression reads about the place of each object:
 * - `['elevation']`: metres above the WGS84 ellipsoid.
 * - `['slope']`: degrees, 0 flat to 90 vertical.
 * - `['aspect']`: the compass direction the ground faces downhill, degrees clockwise from north (0 to 360); 0 on flat ground.
 * - `['longitude']`, `['latitude']`: degrees.
 * - `['weight']`: the density map's weight at the object, 0 to 1 (the procedural patches' without a map).
 * - `['random']`: 0 to 1, fixed per object and different for each setting; `['random', key]` gives the same value
 *   wherever the same whole-number key is used, to tie settings together (a taller object also wider).
 * - `['get', name]`: a number the density map gives at the object, such as a property of the map feature it stands in
 *   (`ScatterFeatureMap`'s `properties`); 0 where the map gives none, or without a map.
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
  random: (salt: number) => number
  /** The density map's number `name` at the object (0 where it gives none). */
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
const MATH_BINARY: Record<string, (a: number, b: number) => number> = {
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '^': (a, b) => a ** b,
}
const COMPARISONS: Record<string, (a: Value, b: Value) => boolean> = {
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '==': (a, b) => a === b,
  '!=': (a, b) => a !== b,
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

/** Where `x` lies between two interpolation stops, as MapLibre computes it. */
const interpolationFactor = (x: number, low: number, high: number, exponentialBase: number): number => {
  const difference = high - low

  if (difference === 0) return 0

  // Clamped first (the factor is monotonic), so metres of input cannot overflow the powers.
  const progress = Math.min(Math.max(x - low, Math.min(0, difference)), Math.max(0, difference))

  if (exponentialBase === 1) return Math.min(1, Math.max(0, progress / difference))

  const logarithm = Math.log(exponentialBase)
  // (b^p - 1) / (b^d - 1), written so that no power exceeds 1.
  const t =
    difference * logarithm > 0
      ? (Math.exp((progress - difference) * logarithm) - Math.exp(-difference * logarithm)) / -Math.expm1(-difference * logarithm)
      : Math.expm1(progress * logarithm) / Math.expm1(difference * logarithm)

  return Math.min(1, Math.max(0, t))
}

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
  /** The base of an `["linear"]` (1) or `["exponential", base]` interpolation; null for anything else. */
  const interpolationBase = (interpolation: unknown): number | null => {
    if (!Array.isArray(interpolation)) return null

    if (interpolation[0] === 'linear' && interpolation.length === 1) return 1

    if (interpolation[0] === 'exponential' && interpolation.length === 2 && typeof interpolation[1] === 'number' && interpolation[1] > 0) {
      return interpolation[1]
    }

    return null
  }

  const fail = (message: string, path: string): never => {
    throw new ScatterExpressionError(setting, message, path)
  }
  const expect = (node: Compiled, type: ValueType, path: string, what: string): Compiled => {
    if (node.type !== type) fail(`${what} must be a ${type}, got a ${node.type}`, path)

    return node
  }

  const compile = (value: ScatterExpression, path: string): Compiled => {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) fail(`${value} is not a finite number`, path)

      return { type: 'number', evaluate: () => value }
    }

    if (typeof value === 'boolean') return { type: 'boolean', evaluate: () => value }

    if (typeof value === 'string') return { type: 'string', evaluate: () => value }

    if (!Array.isArray(value) || value.length === 0) return fail('must be a number, a [minimum, maximum] range or an expression array', path)

    // A range: picked at random per object.
    if (typeof value[0] === 'number') {
      if (value.length !== 2 || typeof value[1] !== 'number' || !(value[0] <= value[1])) {
        return fail(`a range must be [minimum, maximum] with the minimum no larger, got ${JSON.stringify(value)}`, path)
      }

      const [minimum, maximum] = value as unknown as readonly [number, number]

      return { type: 'number', evaluate: context => minimum + (maximum - minimum) * context.random(randomKey) }
    }

    const [operator, ...operands] = value as unknown as readonly [string, ...ScatterExpression[]]

    if (typeof operator !== 'string') return fail('an expression array must start with its operator, such as ["slope"]', path)

    const child = (index: number): Compiled => compile(operands[index]!, `${path}[${index + 1}]`)
    const number = (index: number, what: string): Evaluator => expect(child(index), 'number', `${path}[${index + 1}]`, what).evaluate
    const arity = (count: number): void => {
      if (operands.length !== count) fail(`"${operator}" takes ${count} argument${count === 1 ? '' : 's'}, got ${operands.length}`, path)
    }

    if ((SCATTER_INPUTS as readonly string[]).includes(operator)) {
      arity(0)
      const name = operator as ScatterInput

      return { type: 'number', evaluate: context => context[name] }
    }

    if (operator === 'get') {
      arity(1)
      const name = operands[0]

      if (typeof name !== 'string') return fail('the name of "get" must be a literal string, such as ["get", "height"]', `${path}[1]`)

      return { type: 'number', evaluate: context => context.get(name) }
    }

    if (operator === 'random') {
      if (operands.length > 1) fail('"random" takes no argument, or one whole-number key', path)

      const key = operands.length === 0 ? randomKey : operands[0]

      if (typeof key !== 'number' || !Number.isInteger(key)) return fail('the key of "random" must be a literal whole number', `${path}[1]`)

      const salt = operands.length === 0 ? randomKey : APP_RANDOM_SALT + (key as number)

      return { type: 'number', evaluate: context => context.random(salt) }
    }

    if (operator === '+' || operator === '*' || operator === 'min' || operator === 'max') {
      if (operands.length < 2) fail(`"${operator}" takes 2 or more arguments, got ${operands.length}`, path)

      const values = operands.map((_, index) => number(index, `an argument of "${operator}"`))
      const reduce: (a: number, b: number) => number =
        operator === '+' ? (a, b) => a + b : operator === '*' ? (a, b) => a * b : operator === 'min' ? Math.min : Math.max

      return {
        type: 'number',
        evaluate: context => {
          let result = values[0]!(context) as number

          for (let index = 1; index < values.length; index++) result = reduce(result, values[index]!(context) as number)

          return result
        },
      }
    }

    if (operator === '-') {
      if (operands.length === 1) {
        const operand = number(0, 'the argument of "-"')

        return { type: 'number', evaluate: context => -(operand(context) as number) }
      }

      arity(2)
      const left = number(0, 'the left side of "-"')
      const right = number(1, 'the right side of "-"')

      return { type: 'number', evaluate: context => (left(context) as number) - (right(context) as number) }
    }

    const binary = MATH_BINARY[operator]

    if (binary !== undefined) {
      arity(2)
      const left = number(0, `the left side of "${operator}"`)
      const right = number(1, `the right side of "${operator}"`)

      return { type: 'number', evaluate: context => binary(left(context) as number, right(context) as number) }
    }

    const unary = MATH_UNARY[operator]

    if (unary !== undefined) {
      arity(1)
      const operand = number(0, `the argument of "${operator}"`)

      return { type: 'number', evaluate: context => unary(operand(context) as number) }
    }

    const comparison = COMPARISONS[operator]

    if (comparison !== undefined) {
      arity(2)
      const left = child(0)
      const right = child(1)

      if (left.type !== right.type) fail(`both sides of "${operator}" must have the same type, got a ${left.type} and a ${right.type}`, path)

      if (left.type === 'boolean' && operator !== '==' && operator !== '!=') fail(`"${operator}" compares numbers or strings, not booleans`, path)

      return { type: 'boolean', evaluate: context => comparison(left.evaluate(context), right.evaluate(context)) }
    }

    switch (operator) {
      case 'all':
      case 'any': {
        if (operands.length === 0) fail(`"${operator}" takes 1 or more conditions`, path)

        const conditions = operands.map((_, index) => expect(child(index), 'boolean', `${path}[${index + 1}]`, `a condition of "${operator}"`).evaluate)

        return operator === 'all'
          ? { type: 'boolean', evaluate: context => conditions.every(condition => condition(context)) }
          : { type: 'boolean', evaluate: context => conditions.some(condition => condition(context)) }
      }
      case '!': {
        arity(1)
        const condition = expect(child(0), 'boolean', `${path}[1]`, 'the condition of "!"').evaluate

        return { type: 'boolean', evaluate: context => !condition(context) }
      }
      case 'case': {
        if (operands.length < 3 || operands.length % 2 === 0) {
          fail('"case" takes condition, output pairs and a fallback: ["case", condition, output, …, fallback]', path)
        }

        const branches: [Evaluator, Compiled][] = []

        for (let index = 0; index < operands.length - 1; index += 2) {
          branches.push([expect(child(index), 'boolean', `${path}[${index + 1}]`, 'a condition of "case"').evaluate, child(index + 1)])
        }

        const fallback = child(operands.length - 1)
        const type = sameType([...branches.map(([, output]) => output), fallback], path, 'case', fail)

        return {
          type,
          evaluate: context => {
            for (const [condition, output] of branches) if (condition(context)) return output.evaluate(context)

            return fallback.evaluate(context)
          },
        }
      }
      case 'match': {
        if (operands.length < 4 || operands.length % 2 !== 0) {
          fail('"match" takes an input, label, output pairs and a fallback: ["match", input, label, output, …, fallback]', path)
        }

        const input = child(0)
        const table = new Map<Value, Compiled>()
        const outputs: Compiled[] = []

        for (let index = 1; index < operands.length - 1; index += 2) {
          const labels = operands[index]!
          const output = child(index + 1)

          outputs.push(output)
          for (const label of Array.isArray(labels) ? labels : [labels]) {
            if (typeof label !== 'number' && typeof label !== 'string') {
              fail('the labels of "match" must be literal numbers or strings', `${path}[${index + 1}]`)
            }

            if (input.type !== typeof label) {
              fail(`the labels of "match" must be ${input.type}s, like its input, got ${JSON.stringify(label)}`, `${path}[${index + 1}]`)
            }

            if (table.has(label as Value)) fail(`the label ${JSON.stringify(label)} of "match" appears twice`, `${path}[${index + 1}]`)

            table.set(label as Value, output)
          }
        }

        const fallback = child(operands.length - 1)
        const type = sameType([...outputs, fallback], path, 'match', fail)

        return { type, evaluate: context => (table.get(input.evaluate(context)) ?? fallback).evaluate(context) }
      }
      case 'step': {
        if (operands.length < 2 || operands.length % 2 !== 0) {
          fail('"step" takes an input, a base output, then stop, output pairs: ["step", ["elevation"], base, 1000, output, …]', path)
        }

        const input = number(0, 'the input of "step"')
        const base = child(1)
        const stops = parseStops(operands, 2, path, 'step', fail, compile)
        const type = sameType([base, ...stops.map(([, output]) => output)], path, 'step', fail)

        return {
          type,
          evaluate: context => {
            const x = input(context) as number
            let result = base

            for (const [stop, output] of stops) if (x >= stop) result = output

            return result.evaluate(context)
          },
        }
      }
      case 'interpolate': {
        const interpolation = operands[0]
        const exponentialBase = interpolationBase(interpolation) ?? fail('"interpolate" takes ["linear"] or ["exponential", base] first', `${path}[1]`)

        if (operands.length < 4 || operands.length % 2 !== 0) {
          fail(
            '"interpolate" takes an interpolation, an input, then stop, output pairs: ["interpolate", ["linear"], ["elevation"], 0, output, 3000, output]',
            path,
          )
        }

        const input = number(1, 'the input of "interpolate"')
        const stops = parseStops(operands, 2, path, 'interpolate', fail, compile)

        stops.forEach(([, output], index) => expect(output, 'number', `${path}[${4 + index * 2}]`, 'an output of "interpolate"'))

        return {
          type: 'number',
          evaluate: context => {
            const x = input(context) as number

            if (x <= stops[0]![0]) return stops[0]![1].evaluate(context)

            for (let index = 0; index < stops.length - 1; index++) {
              const [low, lowOutput] = stops[index]!
              const [high, highOutput] = stops[index + 1]!

              if (x <= high) {
                const a = lowOutput.evaluate(context) as number

                return a + ((highOutput.evaluate(context) as number) - a) * interpolationFactor(x, low, high, exponentialBase)
              }
            }

            return stops.at(-1)![1].evaluate(context)
          },
        }
      }
      default:
        return fail(`has an unknown operator "${operator}"`, path)
    }
  }

  const root = compile(expression, '')

  if (root.type !== 'number') fail(`must give a number, but gives a ${root.type}`, '')

  const evaluate = root.evaluate as (context: ScatterExpressionContext) => number

  return context => {
    const value = evaluate(context)

    return Number.isFinite(value) ? value : 0
  }
}

const sameType = (nodes: readonly Compiled[], path: string, operator: string, fail: (message: string, path: string) => never): ValueType => {
  const type = nodes[0]!.type

  for (const node of nodes) if (node.type !== type) fail(`the outputs of "${operator}" must all be ${type}s, got a ${node.type} too`, path)

  return type
}

const parseStops = (
  operands: readonly ScatterExpression[],
  start: number,
  path: string,
  operator: string,
  fail: (message: string, path: string) => never,
  compile: (value: ScatterExpression, path: string) => Compiled,
): [number, Compiled][] => {
  const stops: [number, Compiled][] = []

  for (let index = start; index < operands.length; index += 2) {
    const stop = operands[index]

    if (typeof stop !== 'number' || !Number.isFinite(stop)) fail(`the stops of "${operator}" must be literal numbers`, `${path}[${index + 1}]`)

    if (stops.length > 0 && (stop as number) <= stops.at(-1)![0]) {
      fail(`the stops of "${operator}" must increase: ${String(stop)} follows ${stops.at(-1)![0]}`, `${path}[${index + 1}]`)
    }

    stops.push([stop as number, compile(operands[index + 1]!, `${path}[${index + 2}]`)])
  }

  return stops
}
