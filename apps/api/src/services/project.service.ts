import { apiKeyCache } from '../cache/api-key-cache.js';
import type { Db, DbClient } from '../db.js';
import type { CreateProjectInput, UpdateProjectInput } from '../schemas/project.schema.js';
import { forbidden, notFound } from '../utils/errors.js';
import { recordAuditLog } from './audit.service.js';

export interface ProjectDto {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
}

const PROJECT_SELECT = {
  id: true,
  ownerId: true,
  name: true,
  description: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function assertProjectOwnership(
  db: DbClient,
  userId: string,
  projectId: string,
): Promise<ProjectDto> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: PROJECT_SELECT,
  });

  if (!project) {
    throw notFound('Project not found');
  }

  if (project.ownerId !== userId) {
    throw forbidden('You do not have access to this project');
  }

  return project;
}

export async function createProject(
  db: Db,
  userId: string,
  input: CreateProjectInput,
): Promise<ProjectDto> {
  return db.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        ownerId: userId,
        name: input.name,
        description: input.description,
      },
      select: PROJECT_SELECT,
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'project.created',
      entityType: 'project',
      entityId: project.id,
      projectId: project.id,
      after: { id: project.id, name: project.name, description: project.description },
    });

    return project;
  });
}

export async function listProjects(db: Db, userId: string): Promise<ProjectDto[]> {
  return db.project.findMany({
    where: { ownerId: userId },
    select: PROJECT_SELECT,
    orderBy: { createdAt: 'desc' },
  });
}

export async function getProject(db: Db, userId: string, projectId: string) {
  await assertProjectOwnership(db, userId, projectId);

  const project = await db.project.findUnique({
    where: { id: projectId },
    select: {
      ...PROJECT_SELECT,
      environments: {
        select: {
          id: true,
          projectId: true,
          key: true,
          name: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!project) {
    throw notFound('Project not found');
  }

  return project;
}

export async function updateProject(
  db: Db,
  userId: string,
  projectId: string,
  input: UpdateProjectInput,
): Promise<ProjectDto> {
  return db.$transaction(async (tx) => {
    const existing = await assertProjectOwnership(tx, userId, projectId);

    const updated = await tx.project.update({
      where: { id: projectId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      select: PROJECT_SELECT,
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'project.updated',
      entityType: 'project',
      entityId: projectId,
      projectId,
      before: { name: existing.name, description: existing.description },
      after: { name: updated.name, description: updated.description },
    });

    return updated;
  });
}

export async function deleteProject(db: Db, userId: string, projectId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const existing = await assertProjectOwnership(tx, userId, projectId);

    await tx.project.delete({ where: { id: projectId } });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'project.deleted',
      entityType: 'project',
      entityId: projectId,
      projectId,
      before: { id: existing.id, name: existing.name, description: existing.description },
      after: null,
    });
  });

  apiKeyCache.clear(); // deleted projects take their API keys with them
}
