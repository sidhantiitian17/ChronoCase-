import { execFileSync } from 'node:child_process';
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
