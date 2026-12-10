/** A growable typed array: pushes write in place, `toArray` copies out the filled part. */
export class Growable<T extends Float64Array | Float32Array | Int8Array | Uint8Array | Uint16Array | Uint32Array> {
  array: T
  length = 0
  constructor(protected readonly create: (size: number) => T) {
    this.array = create(1024)
  }

  reserve(count: number): void {
    if (this.length + count <= this.array.length) return

    const next = this.create(Math.max(this.array.length * 2, this.length + count))

    next.set(this.array.subarray(0, this.length))
    this.array = next
  }

  push1(a: number): void {
    this.reserve(1)
    this.array[this.length++] = a
  }

  push2(a: number, b: number): void {
    this.reserve(2)
    this.array[this.length++] = a
    this.array[this.length++] = b
  }

  push3(a: number, b: number, c: number): void {
    this.reserve(3)
    this.array[this.length++] = a
    this.array[this.length++] = b
    this.array[this.length++] = c
  }

  push4(a: number, b: number, c: number, d: number): void {
    this.reserve(4)
    this.array[this.length++] = a
    this.array[this.length++] = b
    this.array[this.length++] = c
    this.array[this.length++] = d
  }

  toArray(): T {
    return this.array.slice(0, this.length) as T
  }
}
