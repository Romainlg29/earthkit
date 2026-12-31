/** A growable typed array: pushes write in place, `toArray` copies out the filled part. */
export class Growable<Values extends Float64Array | Float32Array | Int8Array | Uint8Array | Uint16Array | Int32Array | Uint32Array> {
  array: Values
  length = 0
  constructor(protected readonly create: (size: number) => Values) {
    this.array = create(1024)
  }

  reserve(count: number): void {
    if (this.length + count <= this.array.length) return

    const next = this.create(Math.max(this.array.length * 2, this.length + count))

    next.set(this.array.subarray(0, this.length))
    this.array = next
  }

  push1(first: number): void {
    this.reserve(1)
    this.array[this.length++] = first
  }

  push2(first: number, second: number): void {
    this.reserve(2)
    this.array[this.length++] = first
    this.array[this.length++] = second
  }

  push3(first: number, second: number, third: number): void {
    this.reserve(3)
    this.array[this.length++] = first
    this.array[this.length++] = second
    this.array[this.length++] = third
  }

  push4(first: number, second: number, third: number, fourth: number): void {
    this.reserve(4)
    this.array[this.length++] = first
    this.array[this.length++] = second
    this.array[this.length++] = third
    this.array[this.length++] = fourth
  }

  /** The same four values, `count` times. */
  repeat4(count: number, values: readonly [number, number, number, number]): void {
    const [first, second, third, fourth] = values

    this.reserve(count * 4)
    const { array } = this
    const end = this.length + count * 4

    for (let index = this.length; index < end; index += 4) {
      array[index] = first
      array[index + 1] = second
      array[index + 2] = third
      array[index + 3] = fourth
    }

    this.length = end
  }

  pushAll(values: ArrayLike<number>): void {
    this.reserve(values.length)
    const { array, length } = this

    for (let index = 0; index < values.length; index++) array[length + index] = values[index]!

    this.length = length + values.length
  }

  toArray(): Values {
    return this.array.slice(0, this.length) as Values
  }
}
