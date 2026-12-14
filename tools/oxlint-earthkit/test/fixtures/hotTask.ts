import { Vector3 } from 'three'

const scratch = new Vector3()
const lookup = [1, 2, 3]

export const run = (values: number[], output: Float32Array): void => {
  const copy = [...values]
  const pair = { a: 1 }
  const [first] = values
  const mapped = values.map((value) => value)
  const keys = Object.keys(pair)
  const label = `n${values.length}`
  const joined = 'a' + values.length
  const vector = new Vector3()
  output[0] = first + copy.length + mapped.length + keys.length + label.length + joined.length + vector.x + scratch.x + lookup[0]
  values.push(1)
  JSON.stringify(pair)
}

export const sums = (values: number[], suffix: string): number => {
  let total = 0
  let text = ''
  total += 3
  total += values.length
  total += Math.abs(total)
  text += suffix
  text += 'a'
  text += suffix + 'b'
  text += String(total)
  return total + text.length
}
