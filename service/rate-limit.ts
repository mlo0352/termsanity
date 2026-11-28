/**
 * A credential that can call tools in a loop can hammer the workspace. A token
 * bucket per credential turns a runaway agent into a rate-limit error instead
 * of thousands of navigations.
 */
export class TokenBucket {
  private tokens: number;
  private at: number;
  constructor(
    private capacity = 20,
    private perMinute = 120,
    now = Date.now(),
  ) {
    this.tokens = capacity;
    this.at = now;
  }

  take(now = Date.now()) {
    this.tokens = Math.min(
      this.capacity,
      this.tokens + (Math.max(0, now - this.at) / 60000) * this.perMinute,
    );
    this.at = Math.max(this.at, now);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Seconds until one more call fits, for an honest error message. */
  waitMs(now = Date.now()) {
    const missing = 1 - this.tokens;
    return missing <= 0 ? 0 : Math.ceil((missing / this.perMinute) * 60000);
  }
}
