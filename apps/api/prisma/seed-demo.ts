import { Prisma, PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { generateApiKeyMaterial } from '../src/utils/crypto.js';

const prisma = new PrismaClient();

const ENVIRONMENTS = [
  { key: 'development', name: 'Development' },
  { key: 'staging', name: 'Staging' },
  { key: 'production', name: 'Production' },
] as const;

async function ensureDemoFlag(
  projectId: string,
  envByKey: Map<string, string>,
  spec: {
    key: string;
    name: string;
    description: string;
    type: 'boolean' | 'variant';
    defaultValue: Prisma.InputJsonValue;
    offVariantKey?: string;
    variants?: Array<{ key: string; value: Prisma.InputJsonValue; weight: number }>;
    devState: {
      enabled: boolean;
      rolloutPercentage: number;
      rules?: Array<{
        priority: number;
        conditions: Prisma.InputJsonValue;
        serveValue?: Prisma.InputJsonValue;
        serveVariant?: string;
      }>;
    };
  },
) {
  const existing = await prisma.flag.findUnique({
    where: { projectId_key: { projectId, key: spec.key } },
  });

  if (existing) {
    console.log(`Flag "${spec.key}" already exists (${existing.id})`);
    return existing;
  }

  const devEnvId = envByKey.get('development');
  if (!devEnvId) {
    throw new Error('Development environment missing');
  }

  const created = await prisma.flag.create({
    data: {
      projectId,
      key: spec.key,
      name: spec.name,
      description: spec.description,
      type: spec.type,
      defaultValue: spec.defaultValue,
      offVariantKey: spec.offVariantKey ?? null,
      ...(spec.variants
        ? {
            variants: {
              create: spec.variants.map((v) => ({
                key: v.key,
                value: v.value,
                weight: v.weight,
              })),
            },
          }
        : {}),
      states: {
        create: [...envByKey.entries()].map(([envKey, envId]) => {
          const isDev = envId === devEnvId;
          return {
            environmentId: envId,
            enabled: isDev ? spec.devState.enabled : false,
            rolloutPercentage: isDev ? spec.devState.rolloutPercentage : 0,
            version: 1,
            ...(isDev && spec.devState.rules && envKey === 'development'
              ? {
                  rules: {
                    create: spec.devState.rules.map((r) => ({
                      priority: r.priority,
                      conditions: r.conditions,
                      serveValue: r.serveValue ?? Prisma.JsonNull,
                      serveVariant: r.serveVariant ?? null,
                    })),
                  },
                }
              : {}),
          };
        }),
      },
    },
  });

  console.log(`Created demo flag "${created.key}" (${created.id})`);
  return created;
}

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

  let project = await prisma.project.findFirst({
    where: { name: 'Demo Project', ownerId: owner.id },
    include: { environments: true },
  });

  if (!project) {
    project = await prisma.project.create({
      data: {
        name: 'Demo Project',
        description: 'Default seeded project for local development',
        ownerId: owner.id,
        environments: {
          create: ENVIRONMENTS.map((e) => ({ key: e.key, name: e.name })),
        },
      },
      include: { environments: true },
    });
    console.log(`Created Demo Project (${project.id})`);
  }

  for (const envSpec of ENVIRONMENTS) {
    if (!project.environments.some((e) => e.key === envSpec.key)) {
      const env = await prisma.environment.create({
        data: { projectId: project.id, key: envSpec.key, name: envSpec.name },
      });
      project.environments.push(env);
    }
  }

  const envByKey = new Map(project.environments.map((e) => [e.key, e.id]));

  await ensureDemoFlag(project.id, envByKey, {
    key: 'new-banner',
    name: 'New Announcement Banner',
    description: 'Boolean banner enabled for users in India (country equals IN)',
    type: 'boolean',
    defaultValue: false,
    devState: {
      enabled: true,
      rolloutPercentage: 0,
      rules: [
        {
          priority: 0,
          conditions: [{ attribute: 'country', operator: 'equals', value: 'IN' }],
          serveValue: true,
        },
      ],
    },
  });

  await ensureDemoFlag(project.id, envByKey, {
    key: 'button-color',
    name: 'CTA Button Color Experiment',
    description: 'Three-variant A/B/C button color test (enterprise gets emerald)',
    type: 'variant',
    defaultValue: { label: 'Classic Blue', hex: '#2563eb' },
    offVariantKey: 'blue',
    variants: [
      { key: 'blue', value: { label: 'Classic Blue', hex: '#2563eb' }, weight: 34 },
      { key: 'emerald', value: { label: 'Emerald Green', hex: '#059669' }, weight: 33 },
      { key: 'amber', value: { label: 'Warm Amber', hex: '#d97706' }, weight: 33 },
    ],
    devState: {
      enabled: true,
      rolloutPercentage: 100,
      rules: [
        {
          priority: 0,
          conditions: [{ attribute: 'plan', operator: 'equals', value: 'enterprise' }],
          serveVariant: 'emerald',
        },
      ],
    },
  });

  await ensureDemoFlag(project.id, envByKey, {
    key: 'new-checkout',
    name: 'New Checkout Flow',
    description: '50% deterministic rollout across user keys',
    type: 'boolean',
    defaultValue: false,
    devState: {
      enabled: true,
      rolloutPercentage: 50,
    },
  });

  const devEnvId = envByKey.get('development')!;
  const { rawKey, keyPrefix, keyHash } = generateApiKeyMaterial('client');
  await prisma.apiKey.create({
    data: {
      environmentId: devEnvId,
      name: 'Demo App Client Key',
      keyPrefix,
      keyHash,
      type: 'client',
    },
  });

  console.log('\n--- Demo App Configuration ---');
  console.log(`VITE_API_URL=http://localhost:3000`);
  console.log(`VITE_API_KEY=${rawKey}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
