// A fixed clock keeps demos and tests repeatable (CLOCK_NOW); otherwise real time.
// A frozen clock can be moved by the demo Simulation drawer (set/advance); real time never can.
export function makeClock(nowIso = process.env.CLOCK_NOW) {
  if (nowIso) {
    const start = new Date(nowIso);
    if (Number.isNaN(start.getTime())) throw new Error(`Invalid CLOCK_NOW: ${nowIso}`);
    let current = new Date(start);
    const clock = () => new Date(current);
    clock.frozen = true;
    clock.start = () => new Date(start);
    clock.set = iso => {
      const next = new Date(iso);
      if (Number.isNaN(next.getTime())) throw new Error(`Invalid time: ${iso}`);
      current = next;
    };
    clock.reset = () => { current = new Date(start); };
    return clock;
  }
  const clock = () => new Date();
  clock.frozen = false;
  return clock;
}
