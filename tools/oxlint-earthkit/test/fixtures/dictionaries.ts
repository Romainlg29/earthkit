const counts: Record<string, number> = {}
const cache = {}
const heights = new Float32Array(4)
class Registry {
  items: { [key: string]: number } = {}
  add(name: string, vertex: number) {
    this.items[name] = 1
    counts[name] = 2
    cache[name] = 3
    heights[vertex] = 4
    delete counts[name]
  }
}
