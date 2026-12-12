import type { RuleCondition, RuleInput, RuleOperator, VariantInput } from '@ffs/shared';

export type { RuleCondition, RuleInput, RuleOperator, VariantInput };

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnvironmentSummary {
  id: string;
  projectId: string;
  key: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  environments?: EnvironmentSummary[];
}

export interface FlagVariantDto {
  id: string;
  flagId: string;
  key: string;
  value: unknown;
  weight: number;
}

export interface FlagRuleDto {
  id: string;
  flagStateId: string;
  priority: number;
  conditions: RuleCondition[];
  serveValue?: unknown;
  serveVariant?: string | null;
  rolloutPercentage?: number | null;
}

export interface FlagStateDto {
  id: string;
  flagId: string;
  environmentId: string;
  enabled: boolean;
  rolloutPercentage: number;
  version: number;
  updatedAt: string;
  environment: {
    id: string;
    key: string;
    name: string;
  };
  rules?: FlagRuleDto[];
}

export interface FlagDto {
  id: string;
  projectId: string;
  key: string;
  name: string;
  description: string;
  type: 'boolean' | 'variant';
  defaultValue: unknown;
  offVariantKey: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  variants: FlagVariantDto[];
  states: FlagStateDto[];
}

export type ApiKeyScope = 'admin' | 'server' | 'client';

export interface ApiKeyDto {
  id: string;
  environmentId: string;
  name: string;
  keyPrefix: string;
  type: ApiKeyScope;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface AuditLogDto {
  id: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  projectId: string | null;
  flagId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
}

export interface PaginationDto {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface FlagStatsDto {
  flagId: string;
  environmentId: string | null;
  totalEvaluations: number;
  byReason: Array<{ reason: string; count: number }>;
  byVariant: Array<{ variant: string; count: number }>;
  byDay: Array<{ date: string; count: number }>;
}
