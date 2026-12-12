import type {
  ApiKeyDto,
  ApiKeyScope,
  AuditLogDto,
  AuthUser,
  EnvironmentSummary,
  FlagDto,
  FlagStateDto,
  FlagStatsDto,
  FlagVariantDto,
  PaginationDto,
  ProjectSummary,
  RuleInput,
  VariantInput,
} from '../types/api';

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiClientConfig {
  baseUrl?: string;
  getToken: () => string | null;
  onUnauthorized?: () => void;
  fetchFn?: typeof globalThis.fetch;
}

export interface CreateFlagPayload {
  key: string;
  name: string;
  description?: string;
  type: 'boolean' | 'variant';
  defaultValue: unknown;
  offVariantKey?: string | null;
  variants?: VariantInput[];
}

export interface UpdateFlagPayload {
  name?: string;
  description?: string;
  defaultValue?: unknown;
  offVariantKey?: string | null;
}

export interface UpdateFlagStatePayload {
  enabled: boolean;
  rolloutPercentage: number;
  variants?: VariantInput[];
  rules: RuleInput[];
}

export function createApiClient(config: ApiClientConfig) {
  const baseUrl = (config.baseUrl ?? '/api/v1').replace(/\/+$/, '');
  const fetchFn = config.fetchFn ?? globalThis.fetch.bind(globalThis);

  async function request<T>(
    path: string,
    options: RequestInit & { skipUnauthorizedHandler?: boolean } = {},
  ): Promise<T> {
    const token = config.getToken();
    const headers = new Headers(options.headers);
    if (options.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await fetchFn(`${baseUrl}${path}`, {
      ...options,
      headers,
    });

    if (response.status === 204) {
      return undefined as T;
    }

    let parsed: unknown = null;
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      if (response.status === 401 && !options.skipUnauthorizedHandler) {
        config.onUnauthorized?.();
      }
      const errObj =
        parsed &&
        typeof parsed === 'object' &&
        'error' in parsed &&
        parsed.error &&
        typeof parsed.error === 'object'
          ? (parsed.error as { code?: string; message?: string; details?: unknown })
          : null;

      throw new ApiError(
        response.status,
        errObj?.code ?? 'HTTP_ERROR',
        errObj?.message ?? `Request failed with status ${response.status}`,
        errObj?.details ?? null,
      );
    }

    return parsed as T;
  }

  return {
    login(email: string, password: string) {
      return request<{ user: AuthUser; accessToken: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        skipUnauthorizedHandler: true,
      });
    },

    logout() {
      return request<{ message: string }>('/auth/logout', { method: 'POST' });
    },

    me() {
      return request<{ user: AuthUser }>('/auth/me');
    },

    listProjects() {
      return request<{ projects: ProjectSummary[] }>('/projects');
    },

    createProject(name: string, description = '') {
      return request<{ project: ProjectSummary }>('/projects', {
        method: 'POST',
        body: JSON.stringify({ name, description }),
      });
    },

    listEnvironments(projectId: string) {
      return request<{ environments: EnvironmentSummary[] }>(
        `/projects/${encodeURIComponent(projectId)}/environments`,
      );
    },

    createEnvironment(
      projectId: string,
      key: 'development' | 'staging' | 'production',
      name?: string,
    ) {
      return request<{ environment: EnvironmentSummary }>(
        `/projects/${encodeURIComponent(projectId)}/environments`,
        {
          method: 'POST',
          body: JSON.stringify({ key, ...(name ? { name } : {}) }),
        },
      );
    },

    listFlags(
      projectId: string,
      params: {
        search?: string;
        archived?: 'true' | 'false' | 'all';
        page?: number;
        pageSize?: number;
      } = {},
    ) {
      const qs = new URLSearchParams();
      if (params.search) qs.set('search', params.search);
      if (params.archived) qs.set('archived', params.archived);
      if (params.page) qs.set('page', String(params.page));
      if (params.pageSize) qs.set('pageSize', String(params.pageSize));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ flags: FlagDto[]; pagination: PaginationDto }>(
        `/projects/${encodeURIComponent(projectId)}/flags${suffix}`,
      );
    },

    createFlag(projectId: string, payload: CreateFlagPayload) {
      return request<{ flag: FlagDto }>(`/projects/${encodeURIComponent(projectId)}/flags`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    getFlag(flagId: string) {
      return request<{ flag: FlagDto }>(`/flags/${encodeURIComponent(flagId)}`);
    },

    updateFlag(flagId: string, payload: UpdateFlagPayload) {
      return request<{ flag: FlagDto }>(`/flags/${encodeURIComponent(flagId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
    },

    archiveFlag(flagId: string) {
      return request<{ flag: FlagDto }>(`/flags/${encodeURIComponent(flagId)}`, {
        method: 'DELETE',
      });
    },

    updateFlagState(flagId: string, envId: string, payload: UpdateFlagStatePayload) {
      return request<{ state: FlagStateDto; variants: FlagVariantDto[] }>(
        `/flags/${encodeURIComponent(flagId)}/environments/${encodeURIComponent(envId)}`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        },
      );
    },

    toggleFlag(flagId: string, envId: string, enabled?: boolean) {
      return request<{ state: FlagStateDto }>(
        `/flags/${encodeURIComponent(flagId)}/environments/${encodeURIComponent(envId)}/toggle`,
        {
          method: 'POST',
          body: JSON.stringify(enabled === undefined ? {} : { enabled }),
        },
      );
    },

    listApiKeys(projectId: string, environmentId: string) {
      return request<{ apiKeys: ApiKeyDto[] }>(
        `/projects/${encodeURIComponent(projectId)}/environments/${encodeURIComponent(environmentId)}/api-keys`,
      );
    },

    createApiKey(projectId: string, environmentId: string, name: string, type: ApiKeyScope) {
      return request<{ apiKey: ApiKeyDto; rawKey: string }>(
        `/projects/${encodeURIComponent(projectId)}/environments/${encodeURIComponent(environmentId)}/api-keys`,
        {
          method: 'POST',
          body: JSON.stringify({ name, type }),
        },
      );
    },

    revokeApiKey(projectId: string, environmentId: string, keyId: string) {
      return request<{ apiKey: ApiKeyDto }>(
        `/projects/${encodeURIComponent(projectId)}/environments/${encodeURIComponent(environmentId)}/api-keys/${encodeURIComponent(keyId)}/revoke`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
    },

    listAuditLogs(
      params: { flagId?: string; actor?: string; page?: number; pageSize?: number } = {},
    ) {
      const qs = new URLSearchParams();
      if (params.flagId) qs.set('flagId', params.flagId);
      if (params.actor) qs.set('actor', params.actor);
      if (params.page) qs.set('page', String(params.page));
      if (params.pageSize) qs.set('pageSize', String(params.pageSize));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ auditLogs: AuditLogDto[]; pagination: PaginationDto }>(
        `/audit-logs${suffix}`,
      );
    },

    getFlagStats(flagId: string, params: { env?: string; from?: string; to?: string } = {}) {
      const qs = new URLSearchParams();
      if (params.env) qs.set('env', params.env);
      if (params.from) qs.set('from', params.from);
      if (params.to) qs.set('to', params.to);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<FlagStatsDto>(`/flags/${encodeURIComponent(flagId)}/stats${suffix}`);
    },
  };
}

export type DashboardApiClient = ReturnType<typeof createApiClient>;
