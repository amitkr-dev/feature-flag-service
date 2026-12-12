import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';

const prisma = new PrismaClient();

const ENVIRONMENTS = [
  { key: 'development', name: 'Development' },
  { key: 'staging', name: 'Staging' },
  { key: 'production', name: 'Production' },
] as const;

async function main() {
  const demoEmail = 'demo@featureflags.local';
  const passwordHash = await argon2.hash('DemoPassword123!');

  const owner = await prisma.user.upsert({
    where: { email: demoEmail },
    update: {},
    create: {
      email: demoEmail,
      name: 'Demo Owner',
      passwordHash,
    },
  });

  const existing = await prisma.project.findFirst({
    where: { name: 'Demo Project', ownerId: owner.id },
  });
  if (existing) {
    console.log(`Seed skipped: project "${existing.name}" already exists (${existing.id})`);
    return;
  }

  const project = await prisma.project.create({
    data: {
      name: 'Demo Project',
      description: 'Default seeded project for local development',
      ownerId: owner.id,
      environments: {
        create: ENVIRONMENTS.map((env) => ({ key: env.key, name: env.name })),
      },
    },
    include: { environments: true },
  });

  console.log(`Seeded owner ${owner.email} (${owner.id})`);
  console.log(`Created project "${project.name}" (${project.id})`);
  for (const env of project.environments) {
    console.log(`  environment ${env.key}: ${env.id}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
