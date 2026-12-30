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

  toArray(): Values {
    return this.array.slice(0, this.length) as Values
  }
}
