
const MAX_CAPACITY = 1 << 30; // Largest safe power of 2 for 32-bit bitwise ops

export class RingDeque<T> {
  private buffer: (T | undefined)[];
  private head = 0;
  private tail = 0;
  private count = 0;
  private mask: number;

  constructor(initialCapacity = 1024) {
    if (!Number.isFinite(initialCapacity) || initialCapacity < 1) {
      throw new RangeError("initialCapacity must be a positive finite number");
    }
    if (initialCapacity > MAX_CAPACITY) {
      throw new RangeError(`initialCapacity cannot exceed ${MAX_CAPACITY}`);
    }
    const cap = 1 << Math.ceil(Math.log2(Math.max(2, initialCapacity)));
    this.buffer = new Array(cap);
    this.mask = cap - 1;
  }

  // Add to back (enqueue)
  push(item: T): void {
    if (this.count === this.buffer.length) this.resize();
    this.buffer[this.tail] = item;
    this.tail = (this.tail + 1) & this.mask;
    this.count++;
  }

  // Add to front
  unshift(item: T): void {
    if (this.count === this.buffer.length) this.resize();
    this.head = (this.head - 1) & this.mask;
    this.buffer[this.head] = item;
    this.count++;
  }

  // Remove from front (dequeue)
  shift(): T | undefined {
    if (this.count === 0) return undefined;
    const item = this.buffer[this.head];
    this.buffer[this.head] = undefined;
    this.head = (this.head + 1) & this.mask;
    this.count--;
    return item;
  }

  // Remove from back
  pop(): T | undefined {
    if (this.count === 0) return undefined;
    this.tail = (this.tail - 1) & this.mask;
    const item = this.buffer[this.tail];
    this.buffer[this.tail] = undefined;
    this.count--;
    return item;
  }

  peekStart(): T | undefined{
    if(this.count === 0) return;
    return this.buffer[this.head];
  }

  peekEnd(): T | undefined{
    if(this.count === 0) return;
    return this.buffer[(this.tail - 1) & this.mask];
  }


  // Remove the item at `index`; negative indexes count from the back like Array.at (-1 = last item)
  removeAt(index: number): T | undefined {
    if (!Number.isInteger(index)) return undefined;
    if (index < 0) index += this.count;
    if (index < 0 || index >= this.count) return undefined;
    // Close the gap by shifting whichever side of `index` is shorter
    const item = this.buffer[(this.head + index) & this.mask];
    if (index < this.count - 1 - index) {
      // Fewer items before: move items [0, index) back toward the gap, then advance head
      for (let i = index; i > 0; i--) {
        this.buffer[(this.head + i) & this.mask] = this.buffer[(this.head + i - 1) & this.mask];
      }
      this.buffer[this.head] = undefined;
      this.head = (this.head + 1) & this.mask;
    } else {
      // Fewer items after: move items (index, count) up one, then retreat tail
      for (let i = index; i < this.count - 1; i++) {
        this.buffer[(this.head + i) & this.mask] = this.buffer[(this.head + i + 1) & this.mask];
      }
      this.tail = (this.tail - 1) & this.mask;
      this.buffer[this.tail] = undefined;
    }
    this.count--;
    return item;
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.tail = 0;
    this.count = 0;
  }

  // Hand-written iterator rather than a generator: generators add per-item overhead
  [Symbol.iterator](): IterableIterator<T> {
    let i = 0;
    const iterator: IterableIterator<T> = {
      next: (): IteratorResult<T> => {
        if (i >= this.count) return { done: true, value: undefined };
        return { done: false, value: this.buffer[(this.head + i++) & this.mask] as T };
      },
      [Symbol.iterator]: () => iterator,
    };
    return iterator;
  }

  *drain(): IterableIterator<T> {
    while (this.count > 0) {
      yield this.shift()!;
    }
  }

  get length(): number {
    return this.count;
  }

  private resize(): void {
    const oldCap = this.buffer.length;
    const newBuffer = new Array<T | undefined>(oldCap * 2);
    for (let i = 0; i < this.count; i++) {
      newBuffer[i] = this.buffer[(this.head + i) & this.mask];
    }
    this.buffer = newBuffer;
    this.head = 0;
    this.tail = this.count;
    this.mask = newBuffer.length - 1;
  }
}
