import { IMessageBridgeError } from "./errors"

export type EventBusOpts = {
  capacity: number
  /** Maximum number of blocked producer waiters allowed (bounded backpressure). */
  maxBlockedProducers?: number
}

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export class EventBus<T> {
  /**
   * Bounded async event queue with backpressure.
   *
   * Policy:
   * - `events()` is single-consumer; a second iterator throws `MULTIPLE_EVENT_CONSUMERS`.
   * - Buffer is bounded by `capacity`; `emit()` blocks when full (no drops).
   * - Concurrent `next()` calls on the same iterator reject with `EVENT_BUS_CONCURRENT_NEXT`.
   * - `stop()` prevents future `emit()`; queued items can still be drained, then iteration completes.
   */
  private readonly capacity: number
  private readonly maxBlockedProducers: number
  private readonly queue: T[] = []
  private readonly blockedProducers: Array<Deferred<void>> = []
  private availableSlots: number

  private stopped = false
  private consumerActive = false
  private waitingConsumer: Deferred<IteratorResult<T>> | null = null

  constructor(opts: EventBusOpts) {
    if (!Number.isInteger(opts.capacity) || opts.capacity < 1) {
      throw new Error(`EventBus capacity must be >= 1 (got ${String(opts.capacity)})`)
    }

    const maxBlockedProducers = opts.maxBlockedProducers ?? 100
    if (!Number.isInteger(maxBlockedProducers) || maxBlockedProducers < 0) {
      throw new Error(
        `EventBus maxBlockedProducers must be an integer >= 0 (got ${String(opts.maxBlockedProducers)})`
      )
    }

    this.capacity = opts.capacity
    this.maxBlockedProducers = maxBlockedProducers
    this.availableSlots = opts.capacity
  }

  async emit(value: T): Promise<void> {
    if (this.stopped) throw new IMessageBridgeError("EVENT_BUS_STOPPED", "EventBus stopped")

    if (this.waitingConsumer) {
      const wc = this.waitingConsumer as Deferred<IteratorResult<T>>
      this.waitingConsumer = null
      wc.resolve({ value, done: false })
      return
    }

    await this.acquireSlot()

    if (this.stopped) {
      this.releaseSlot()
      throw new IMessageBridgeError("EVENT_BUS_STOPPED", "EventBus stopped")
    }

    // A consumer may have started waiting while we were blocked on capacity.
    if (this.waitingConsumer) {
      const wc = this.waitingConsumer as Deferred<IteratorResult<T>>
      this.waitingConsumer = null
      wc.resolve({ value, done: false })
      this.releaseSlot()
      return
    }

    this.queue.push(value)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true

    for (const p of this.blockedProducers.splice(0)) {
      p.reject(new IMessageBridgeError("EVENT_BUS_STOPPED", "EventBus stopped"))
    }

    if (this.waitingConsumer && this.queue.length === 0) {
      const wc = this.waitingConsumer
      this.waitingConsumer = null
      this.consumerActive = false
      wc.resolve({ value: undefined, done: true })
    }
  }

  events(): AsyncIterable<T> {
    const self = this
    return {
      [Symbol.asyncIterator](): AsyncIterator<T> {
        if (self.consumerActive) {
          throw new IMessageBridgeError(
            "MULTIPLE_EVENT_CONSUMERS",
            "events() supports a single concurrent consumer"
          )
        }
        self.consumerActive = true

        const close = (): IteratorResult<T> => {
          self.consumerActive = false
          if (self.waitingConsumer) {
            const wc = self.waitingConsumer
            self.waitingConsumer = null
            wc.resolve({ value: undefined, done: true })
          }
          return { value: undefined, done: true }
        }

        const next = (): Promise<IteratorResult<T>> => {
          if (self.queue.length > 0) {
            const value = self.queue.shift() as T
            self.releaseSlot()
            return Promise.resolve({ value, done: false })
          }

          if (self.stopped) return Promise.resolve(close())

          if (self.waitingConsumer) {
            return Promise.reject(
              new IMessageBridgeError(
                "EVENT_BUS_CONCURRENT_NEXT",
                "Concurrent next() calls are not supported"
              )
            )
          }
          self.waitingConsumer = deferred<IteratorResult<T>>()
          return self.waitingConsumer.promise
        }

        return {
          next,
          return: async () => close()
        }
      }
    }
  }

  /** Acquire one buffer slot (FIFO) or block until available. */
  private async acquireSlot(): Promise<void> {
    if (this.availableSlots > 0 && this.blockedProducers.length === 0) {
      this.availableSlots--
      return
    }

    if (this.blockedProducers.length >= this.maxBlockedProducers) {
      throw new IMessageBridgeError("EVENT_BUS_OVERLOADED", "EventBus overloaded")
    }

    const wait = deferred<void>()
    this.blockedProducers.push(wait)
    await wait.promise
  }

  /** Release one buffer slot, waking the oldest blocked producer. */
  private releaseSlot(): void {
    if (this.blockedProducers.length > 0) {
      const next = this.blockedProducers.shift() as Deferred<void>
      next.resolve()
      return
    }
    if (this.availableSlots < this.capacity) this.availableSlots++
  }
}
