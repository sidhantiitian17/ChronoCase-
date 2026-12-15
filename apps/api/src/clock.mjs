// A fixed clock keeps demos and tests repeatable (CLOCK_NOW); otherwise real time.
export function makeClock(nowIso = process.env.CLOCK_NOW) {
  if (nowIso) {
    const fixed = new Date(nowIso);
    if (Number.isNaN(fixed.getTime())) throw new Error(`Invalid CLOCK_NOW: ${nowIso}`);
    return () => new Date(fixed);
  }
  return () => new Date();
}
