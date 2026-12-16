// Tenant configuration: regions (with working calendars), queues and the routing table are rows on the
// tenant's organization, so onboarding a customer is data entry, not a code change.
import { createHash } from 'node:crypto';
import { ZenEngine } from '@gorules/zen-engine';
import { z } from 'zod';
import { SYSTEM_QUEUES, RegionConfig, QueueConfig, Branding, MacroInput } from '@chronocase/shared';
import { organizationPublic } from './present.mjs';

const engine = new ZenEngine();
const decisions = new Map(); // organizationId -> { hash, decision }

/** The tenant's compiled routing decision, or null when it has no routing table (everything goes to TRIAGE). */
export function routingDecision(organization) {
  if (!organization.routingRules) return null;
  const json = JSON.stringify(organization.routingRules);
  const hash = createHash('sha256').update(json).digest('hex');
  const cached = decisions.get(organization.id);
  if (cached?.hash === hash) return cached.decision;
  const decision = engine.createDecision(Buffer.from(json));
  decisions.set(organization.id, { hash, decision });
  return decision;
}

const calendarOf = r => ({ name: r.name, offsetMinutes: r.offsetMinutes, weekendDays: r.weekendDays, holidays: r.holidays });

/** GET /api/org/config: branding, regions with calendars, queues in display order. */
export async function orgConfig(db, organizationId) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: organizationId },
    include: { regions: { orderBy: { code: 'asc' } }, queues: { orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] } } });
  return {
    organization: organizationPublic(org),
    regions: org.regions.map(r => ({ code: r.code, ...calendarOf(r) })),
    queues: org.queues.map(q => ({ code: q.code, name: q.name, kind: q.kind })),
  };
}

/** The tenant's calendars keyed by region code (the Simulation drawer's shape). */
export async function calendarsOf(db, organizationId) {
  const regions = await db.region.findMany({ where: { organizationId }, orderBy: { code: 'asc' } });
  return Object.fromEntries(regions.map(r => [r.code, calendarOf(r)]));
}

export async function queueExists(db, organizationId, code) {
  return Boolean(await db.queue.findFirst({ where: { organizationId, code }, select: { id: true } }));
}

export async function regionExists(db, organizationId, code) {
  return Boolean(await db.region.findFirst({ where: { organizationId, code }, select: { id: true } }));
}

/**
 * Create or update a tenant from a config object (see apps/api/seed-data/demo-tenant.json).
 * SYSTEM queues are always created, so the workflow works for any tenant.
 */
export const TenantConfig = z.object({
  organization: z.object({ id: z.string().min(1).max(64), slug: z.string().regex(/^[a-z0-9-]{2,40}$/), name: z.string().min(1).max(120),
    branding: Branding.partial().optional() }),
  regions: z.array(RegionConfig).default([]),
  queues: z.array(QueueConfig.partial({ kind: true })).default([]),
  routingRules: z.record(z.string(), z.unknown()).nullable().default(null),
  macros: z.array(MacroInput).max(200).default([]), // canned replies, upserted by title
}).passthrough();

export async function upsertTenant(db, input) {
  const { organization: o, regions, queues, routingRules, macros } = TenantConfig.parse(input);
  if (routingRules) engine.createDecision(Buffer.from(JSON.stringify(routingRules))); // a broken table fails here, not on the first ticket
  const b = o.branding ?? {};
  const data = { slug: o.slug, name: o.name, productName: b.productName ?? 'ChronoCase', logoUrl: b.logoUrl ?? null,
    ...(b.primaryColor && { primaryColor: b.primaryColor }), ...(b.accentColor && { accentColor: b.accentColor }), routingRules };
  const org = await db.organization.upsert({ where: { id: o.id }, create: { id: o.id, ...data }, update: data });
  for (const r of regions) {
    const row = { name: r.name, offsetMinutes: r.offsetMinutes, weekendDays: r.weekendDays, holidays: r.holidays ?? [] };
    await db.region.upsert({ where: { organizationId_code: { organizationId: org.id, code: r.code } },
      create: { organizationId: org.id, code: r.code, ...row }, update: row });
  }
  const given = new Map(queues.map((q, i) => [q.code, { ...q, sortOrder: i }]));
  for (const code of SYSTEM_QUEUES) if (!given.has(code)) given.set(code, { code, name: code[0] + code.slice(1).toLowerCase(), kind: 'SYSTEM', sortOrder: given.size });
  for (const q of given.values()) {
    const kind = SYSTEM_QUEUES.includes(q.code) ? 'SYSTEM' : 'TEAM';
    await db.queue.upsert({ where: { organizationId_code: { organizationId: org.id, code: q.code } },
      create: { organizationId: org.id, code: q.code, name: q.name, kind, sortOrder: q.sortOrder },
      update: { name: q.name, kind, sortOrder: q.sortOrder } });
  }
  for (const m of macros) {
    const row = { body: m.body, intents: m.intents, internal: m.internal };
    await db.macro.upsert({ where: { organizationId_title: { organizationId: org.id, title: m.title } },
      create: { organizationId: org.id, title: m.title, ...row }, update: row });
  }
  return org;
}
