/** Browser lifetime of a paired setup before it reaches the guarded endpoint. */
export class VaultSetupAttempt {
  private readonly prompts = new AbortController();
  /** Public label used to help the owner remove an unused credential. */
  passkeyName = '';

  /** Holds the one-use proof in memory until the local deadline in Unix milliseconds. */
  constructor(private ticket: string, readonly deadline: number) {}

  /** Limits outstanding native prompts to this attempt. */
  get signal(): AbortSignal { return this.prompts.signal; }

  /** Claims the ticket once, so later expiry cannot interrupt an in-flight setup. */
  takeTicket(now: number): string | null {
    if (now >= this.deadline || !this.ticket) return null;
    const ticket = this.ticket;
    this.ticket = '';
    return ticket;
  }

  /** Blanks any unspent ticket and aborts work only while setup has yet to be sent. */
  abandon(): void {
    if (!this.ticket) return;
    this.ticket = '';
    this.prompts.abort();
  }
}
