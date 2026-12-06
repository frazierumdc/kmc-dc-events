// A fixed time: every `new Date()` and `Date.now()` give it; dates built from a value are
// untouched. Used only to make the golden hand-overs (test-golden.ts) and golden emails
// (test-golden-mail.ts) repeatable. Loaded with `node --import` before a program, it fixes
// GOLDEN_NOW for the whole process; fixClock fixes a time in this process until undone.

const RealDate = Date;

/** Fixes the time at `iso` until the function it returns is called. */
export function fixClock(iso: string): () => void {
  const fixed = Date.parse(iso);
  if (Number.isNaN(fixed)) throw new Error(`Not an ISO time: ${iso}`);
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(fixed);
      else super(...(args as [string | number | Date]));
    }
    static override now(): number {
      return fixed;
    }
  }
  globalThis.Date = FixedDate as DateConstructor;
  return () => {
    globalThis.Date = RealDate;
  };
}

if (process.env.GOLDEN_NOW) fixClock(process.env.GOLDEN_NOW);
