// Protects the system from a provider that is slow, down or overloaded. One instance guards all
// the tools of one provider, so a failing search service cannot take the chat down with it.
export class ProviderUnavailableError extends Error {}

export type ProviderGuardOptions = {
  maxConcurrent: number;
  failureThreshold: number;
  openForMs: number;
  now?: () => number;
};

export class ProviderGuard {
  private inFlight = 0;
  private failures = 0;
  private openUntil = 0;
  private readonly now: () => number;

  constructor(private readonly options: ProviderGuardOptions) {
    this.now = options.now ?? Date.now;
  }

  get isOpen() {
    return this.now() < this.openUntil;
  }

  // Runs one call. Refuses fast when the circuit is open or too many calls are already running.
  async run<T>(call: () => Promise<T>): Promise<T> {
    if (this.isOpen) throw new ProviderUnavailableError('The search service is paused after repeated errors.');
    if (this.inFlight >= this.options.maxConcurrent) throw new ProviderUnavailableError('The search service is busy.');
    this.inFlight += 1;
    try {
      const result = await call();
      this.failures = 0;
      return result;
    } catch (error) {
      this.failures += 1;
      if (this.failures >= this.options.failureThreshold) {
        this.openUntil = this.now() + this.options.openForMs;
        this.failures = 0;
      }
      throw error;
    } finally {
      this.inFlight -= 1;
    }
  }
}
