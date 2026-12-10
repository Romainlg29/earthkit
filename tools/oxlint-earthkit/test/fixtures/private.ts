export class Holder {
  #secret = 1
  protected open = 2
  #hidden() {
    return this.#secret
  }
}
