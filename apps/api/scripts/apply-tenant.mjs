// Create or update a tenant from a config file: branding, regions with working calendars, queues and its
// routing table. Users and agencies are not touched. Usage:
//   npm run tenant:apply -- path/to/tenant.json
// See apps/api/seed-data/demo-tenant.json for the format; routingRulesFile is relative to the config file.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { OrgConfig } from '@chronocase/shared';
import { loadTenantFile } from '../src/seed.mjs';
import { upsertTenant, orgConfig } from '../src/tenant.mjs';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run tenant:apply -- <tenant.json>');
  process.exit(2);
}
const config = loadTenantFile(pathToFileURL(resolve(file)));
const prisma = new PrismaClient();
try {
  const org = await upsertTenant(prisma, config);
  const applied = OrgConfig.parse(await orgConfig(prisma, org.id));
  console.log(`Tenant ${applied.organization.slug}: ${applied.regions.length} region(s), ${applied.queues.length} queue(s), ` +
    `routing table ${config.routingRules ? 'set' : 'not set (everything goes to TRIAGE)'}`);
} finally {
  await prisma.$disconnect();
}
