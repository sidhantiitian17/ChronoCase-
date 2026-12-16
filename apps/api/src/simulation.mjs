// Demo simulation state (deck: "simulated availability/holidays via Simulation drawer").
// In-memory and per process on purpose: it never touches stored tickets, only the clock and desk outages
// the SLA reads. Only available when the clock is frozen (CLOCK_NOW), so production time is never faked.
const outages = []; // [{ id, organizationId, region, name, start, end }]

export function deskOutages(organizationId, region) {
  return outages.filter(o => o.organizationId === organizationId && o.region === region);
}
/** One tenant's outages, without the tenant id. */
export function listOutages(organizationId) {
  return outages.filter(o => o.organizationId === organizationId).map(({ organizationId: _, ...o }) => o);
}
export function addOutage(o) {
  const row = { id: `out-${outages.length + 1}`, ...o };
  outages.push(row);
  return row;
}
export function resetSimulation() {
  outages.length = 0;
}
