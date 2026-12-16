import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { seed } from '../src/seed.mjs';

const prisma = new PrismaClient();
let seeded = false;

try {
  const count = await prisma.organization.count();
  if (count === 0) {
    await seed(prisma);
    console.log('Seeded ChronoCase demo data');
    seeded = true;
  } else {
    console.log(`Database already has ${count} organization(s); skipping seed`);
    if (process.env.CHRONOCASE_JUDGE_DEMO === '1') {
      // Idempotent backfill on the existing synthetic judge DB. Never reset tickets.
      const config = JSON.parse(await readFile(new URL('../seed-data/demo-tenant.json', import.meta.url), 'utf8'));
      const organization = await prisma.organization.findUnique({ where: { slug: config.organization.slug } });
      if (organization && config.macros?.length) {
        await prisma.macro.createMany({ data: config.macros.map(m => ({
          organizationId: organization.id, title: m.title, body: m.body, intents: m.intents, internal: m.internal,
        })), skipDuplicates: true });
      }
    }
  }
} finally {
  await prisma.$disconnect();
}

if (seeded && process.env.SEED_BULK === '1') {
  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
  execFileSync(process.execPath, ['packages/engines/scripts/seed-55k.mjs'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
}
