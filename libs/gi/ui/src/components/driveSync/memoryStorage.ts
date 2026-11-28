// Test-only Storage stand-in. Like real Storage, `for..in` and Object.keys see
// only stored keys: class methods live on the prototype and are non-enumerable.
export class MemoryStorage {
  [key: string]: any
  getItem(key: string): string | null {
    return Object.keys(this).includes(key) ? this[key] : null
  }
  setItem(key: string, value: string): void {
    this[key] = String(value)
  }
  removeItem(key: string): void {
    delete this[key]
  }
  clear(): void {
    for (const key of Object.keys(this)) delete this[key]
  }
}
