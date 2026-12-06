// Loaded with `node --import` before a program, so it runs at a fixed time: every `new Date()`
// and `Date.now()` give GOLDEN_NOW. Used only to make the golden hand-overs (test-golden.ts)
// and golden emails (test-golden-mail.ts) repeatable; dates built from a value are untouched.

const fixed = Date.parse(process.env.GOLDEN_NOW ?? "");
if (Number.isNaN(fixed)) throw new Error("Set GOLDEN_NOW to an ISO time.");

const RealDate = Date;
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
