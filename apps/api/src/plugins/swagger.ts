import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { OpenAPIV3 } from 'openapi-types';

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface OperationMetadata {
  tags: string[];
  summary: string;
  description?: string;
  security?: Array<Record<string, string[]>>;
  parameters?: OpenAPIV3.ParameterObject[];
  requestBody?: OpenAPIV3.RequestBodyObject;
  responses: OpenAPIV3.ResponsesObject;
}

function jsonContent(schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject) {
  return { 'application/json': { schema } };
}

function errorResponse(description: string): OpenAPIV3.ResponseObject {
  return {
    description,
    content: jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
  };
}

function jsonRequest(
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  required = true,
): OpenAPIV3.RequestBodyObject {
  return {
    required,
    content: jsonContent(schema),
  };
}

function uuidPathParam(name: string, description: string): OpenAPIV3.ParameterObject {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: { type: 'string', format: 'uuid' },
  };
}

const BEARER_SECURITY = [{ bearerAuth: [] }];
const SDK_KEY_SECURITY = [{ apiKeyAuth: [] }];

const OPERATION_SPECS: Record<string, OperationMetadata> = {
  'GET /health': {
    tags: ['Health'],
    summary: 'Health check',
    description: 'Verifies API process health and PostgreSQL connectivity.',
    responses: {
      200: {
        description: 'Service and database are healthy',
        content: jsonContent({
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['ok'] },
            database: { type: 'string', enum: ['up'] },
          },
        }),
      },
      503: {
        description: 'Database unreachable',
        content: jsonContent({
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['degraded'] },
            database: { type: 'string', enum: ['down'] },
          },
        }),
      },
    },
  },
  'POST /api/v1/auth/register': {
    tags: ['Auth'],
    summary: 'Register a user account',
    description: 'Enabled only when ALLOW_REGISTRATION=true (returns 403 otherwise).',
    requestBody: jsonRequest({
      type: 'object',
      required: ['email', 'name', 'password'],
      properties: {
        email: { type: 'string', format: 'email' },
        name: { type: 'string', minLength: 2, maxLength: 100 },
        password: { type: 'string', minLength: 8, maxLength: 128 },
      },
    }),
    responses: {
      201: {
        description: 'User created and JWT issued',
        content: jsonContent({ $ref: '#/components/schemas/AuthResponse' }),
      },
      400: errorResponse('Validation failed'),
      403: errorResponse('Registration disabled'),
      409: errorResponse('Email already registered'),
    },
  },
  'POST /api/v1/auth/login': {
    tags: ['Auth'],
    summary: 'Log in with email and password',
    requestBody: jsonRequest({
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 1 },
      },
    }),
    responses: {
      200: {
        description: 'Authenticated successfully',
        content: jsonContent({ $ref: '#/components/schemas/AuthResponse' }),
      },
      400: errorResponse('Validation failed'),
      401: errorResponse('Invalid credentials'),
    },
  },
  'POST /api/v1/auth/logout': {
    tags: ['Auth'],
    summary: 'Log out and revoke current JWT',
    security: BEARER_SECURITY,
    responses: {
      200: {
        description: 'Token revoked',
        content: jsonContent({
          type: 'object',
          properties: { message: { type: 'string' } },
        }),
      },
      401: errorResponse('Missing, expired, or revoked JWT'),
    },
  },
  'GET /api/v1/auth/me': {
    tags: ['Auth'],
    summary: 'Get authenticated user profile',
    security: BEARER_SECURITY,
    responses: {
      200: {
        description: 'Current user profile',
        content: jsonContent({
          type: 'object',
          properties: { user: { $ref: '#/components/schemas/User' } },
        }),
      },
      401: errorResponse('Unauthorized'),
    },
  },
  'POST /api/v1/projects': {
    tags: ['Projects'],
    summary: 'Create a project',
    security: BEARER_SECURITY,
    requestBody: jsonRequest({
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 100 },
        description: { type: 'string', maxLength: 500 },
      },
    }),
    responses: {
      201: { description: 'Project created' },
      400: errorResponse('Validation failed'),
      401: errorResponse('Unauthorized'),
    },
  },
  'GET /api/v1/projects': {
    tags: ['Projects'],
    summary: 'List projects owned by the current user',
    security: BEARER_SECURITY,
    responses: {
      200: { description: 'Owned projects list' },
      401: errorResponse('Unauthorized'),
    },
  },
  'GET /api/v1/projects/{projectId}': {
    tags: ['Projects'],
    summary: 'Get project details',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('projectId', 'Project ID')],
    responses: {
      200: { description: 'Project details' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Project not found'),
    },
  },
  'PATCH /api/v1/projects/{projectId}': {
    tags: ['Projects'],
    summary: 'Update project metadata',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('projectId', 'Project ID')],
    requestBody: jsonRequest({
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 100 },
        description: { type: 'string', maxLength: 500 },
      },
    }),
    responses: {
      200: { description: 'Updated project' },
      400: errorResponse('Validation failed'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Project not found'),
    },
  },
  'DELETE /api/v1/projects/{projectId}': {
    tags: ['Projects'],
    summary: 'Delete a project',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('projectId', 'Project ID')],
    responses: {
      204: { description: 'Project deleted' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Project not found'),
    },
  },
  'POST /api/v1/projects/{projectId}/environments': {
    tags: ['Environments'],
    summary: 'Create an environment and initialize states for active flags',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('projectId', 'Project ID')],
    requestBody: jsonRequest({
      type: 'object',
      required: ['key'],
      properties: {
        key: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' },
        name: { type: 'string', minLength: 1, maxLength: 100 },
      },
    }),
    responses: {
      201: { description: 'Environment created' },
      400: errorResponse('Validation failed'),
      403: errorResponse('Forbidden'),
      409: errorResponse('Environment key already exists in project'),
    },
  },
  'GET /api/v1/projects/{projectId}/environments': {
    tags: ['Environments'],
    summary: 'List project environments',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('projectId', 'Project ID')],
    responses: {
      200: { description: 'Environments list' },
      403: errorResponse('Forbidden'),
    },
  },
  'PATCH /api/v1/projects/{projectId}/environments/{environmentId}': {
    tags: ['Environments'],
    summary: 'Update environment key or name',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('projectId', 'Project ID'),
      uuidPathParam('environmentId', 'Environment ID'),
    ],
    requestBody: jsonRequest({
      type: 'object',
      properties: {
        key: { type: 'string' },
        name: { type: 'string' },
      },
    }),
    responses: {
      200: { description: 'Updated environment' },
      400: errorResponse('Validation failed'),
      403: errorResponse('Forbidden'),
      404: errorResponse('Environment not found'),
    },
  },
  'DELETE /api/v1/projects/{projectId}/environments/{environmentId}': {
    tags: ['Environments'],
    summary: 'Delete an environment and close active SSE streams',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('projectId', 'Project ID'),
      uuidPathParam('environmentId', 'Environment ID'),
    ],
    responses: {
      204: { description: 'Environment deleted' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Environment not found'),
    },
  },
  'POST /api/v1/projects/{projectId}/environments/{environmentId}/api-keys': {
    tags: ['API Keys'],
    summary: 'Generate a scoped API key (returns rawKey once)',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('projectId', 'Project ID'),
      uuidPathParam('environmentId', 'Environment ID'),
    ],
    requestBody: jsonRequest({
      type: 'object',
      required: ['name', 'type'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 100 },
        type: { type: 'string', enum: ['admin', 'server', 'client'] },
      },
    }),
    responses: {
      201: { description: 'API key generated with one-time rawKey' },
      400: errorResponse('Validation failed'),
      403: errorResponse('Forbidden'),
    },
  },
  'GET /api/v1/projects/{projectId}/environments/{environmentId}/api-keys': {
    tags: ['API Keys'],
    summary: 'List masked API keys for an environment',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('projectId', 'Project ID'),
      uuidPathParam('environmentId', 'Environment ID'),
    ],
    responses: {
      200: { description: 'API key metadata (hashes never exposed)' },
      403: errorResponse('Forbidden'),
    },
  },
  'POST /api/v1/projects/{projectId}/environments/{environmentId}/api-keys/{keyId}/revoke': {
    tags: ['API Keys'],
    summary: 'Revoke an API key',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('projectId', 'Project ID'),
      uuidPathParam('environmentId', 'Environment ID'),
      uuidPathParam('keyId', 'API Key ID'),
    ],
    responses: {
      200: { description: 'Revoked key metadata' },
      403: errorResponse('Forbidden'),
      404: errorResponse('API key not found'),
    },
  },
  'POST /api/v1/api-keys/verify': {
    tags: ['API Keys'],
    summary: 'Verify an API key and optional required scope',
    description:
      'Accepts X-API-Key header, Authorization: Bearer header, or body.key. Rate-limited per key.',
    requestBody: jsonRequest(
      {
        type: 'object',
        properties: {
          key: { type: 'string' },
          requiredScope: { type: 'string', enum: ['admin', 'server', 'client'] },
        },
      },
      false,
    ),
    responses: {
      200: { description: 'Key verified' },
      401: errorResponse('Unknown or revoked API key'),
      403: errorResponse('Scope mismatch'),
      429: errorResponse('Rate limit exceeded'),
    },
  },
  'GET /api/v1/projects/{projectId}/flags': {
    tags: ['Flags'],
    summary: 'List flags with per-environment state summaries',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('projectId', 'Project ID'),
      { name: 'search', in: 'query', schema: { type: 'string' } },
      { name: 'archived', in: 'query', schema: { type: 'boolean' } },
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
      {
        name: 'pageSize',
        in: 'query',
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
    ],
    responses: {
      200: { description: 'Paginated flag list' },
      403: errorResponse('Forbidden'),
    },
  },
  'POST /api/v1/projects/{projectId}/flags': {
    tags: ['Flags'],
    summary: 'Create a feature flag and initialize FlagStates for every environment',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('projectId', 'Project ID')],
    requestBody: jsonRequest({
      type: 'object',
      required: ['key', 'name', 'type', 'defaultValue'],
      properties: {
        key: { type: 'string', pattern: '^[a-z0-9-]+$' },
        name: { type: 'string' },
        description: { type: 'string' },
        type: { type: 'string', enum: ['boolean', 'variant'] },
        defaultValue: {},
        offVariantKey: { type: 'string', nullable: true },
        variants: {
          type: 'array',
          items: { $ref: '#/components/schemas/VariantInput' },
        },
      },
    }),
    responses: {
      201: { description: 'Flag created' },
      400: errorResponse('Validation error'),
      409: errorResponse('Duplicate flag key in project'),
    },
  },
  'GET /api/v1/flags/{flagId}': {
    tags: ['Flags'],
    summary: 'Get full flag configuration, states, variants, and rules',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('flagId', 'Flag ID')],
    responses: {
      200: { description: 'Flag details' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Flag not found'),
    },
  },
  'PATCH /api/v1/flags/{flagId}': {
    tags: ['Flags'],
    summary: 'Update flag-level metadata or defaultValue',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('flagId', 'Flag ID')],
    requestBody: jsonRequest({
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        defaultValue: {},
        offVariantKey: { type: 'string', nullable: true },
      },
    }),
    responses: {
      200: { description: 'Flag updated' },
      400: errorResponse('Validation failed'),
      403: errorResponse('Forbidden'),
    },
  },
  'DELETE /api/v1/flags/{flagId}': {
    tags: ['Flags'],
    summary: 'Archive a flag (soft delete only)',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('flagId', 'Flag ID')],
    responses: {
      200: { description: 'Flag archived' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Flag not found'),
    },
  },
  'PUT /api/v1/flags/{flagId}/environments/{envId}': {
    tags: ['Flags'],
    summary: 'Set enabled, rolloutPercentage, variants, and targeting rules atomically',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('flagId', 'Flag ID'), uuidPathParam('envId', 'Environment ID')],
    requestBody: jsonRequest({
      type: 'object',
      required: ['enabled', 'rolloutPercentage', 'rules'],
      properties: {
        enabled: { type: 'boolean' },
        rolloutPercentage: { type: 'integer', minimum: 0, maximum: 100 },
        variants: {
          type: 'array',
          items: { $ref: '#/components/schemas/VariantInput' },
        },
        rules: {
          type: 'array',
          items: { $ref: '#/components/schemas/RuleInput' },
        },
      },
    }),
    responses: {
      200: { description: 'Environment state updated, version incremented, event emitted' },
      400: errorResponse('Invalid operators, weights != 100, or rollout outside 0-100'),
      403: errorResponse('Forbidden'),
    },
  },
  'POST /api/v1/flags/{flagId}/environments/{envId}/toggle': {
    tags: ['Flags'],
    summary: 'Toggle or explicitly set flag enabled state in an environment',
    security: BEARER_SECURITY,
    parameters: [uuidPathParam('flagId', 'Flag ID'), uuidPathParam('envId', 'Environment ID')],
    requestBody: jsonRequest(
      {
        type: 'object',
        properties: { enabled: { type: 'boolean' } },
      },
      false,
    ),
    responses: {
      200: { description: 'Toggled state returned' },
      403: errorResponse('Forbidden'),
    },
  },
  'GET /api/v1/flags/{flagId}/stats': {
    tags: ['Analytics'],
    summary: 'Aggregated evaluation analytics by reason, variant, and UTC day',
    security: BEARER_SECURITY,
    parameters: [
      uuidPathParam('flagId', 'Flag ID'),
      {
        name: 'env',
        in: 'query',
        description: 'Environment UUID or key (e.g. production)',
        schema: { type: 'string' },
      },
      { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
      { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
    ],
    responses: {
      200: { description: 'Evaluation statistics breakdown' },
      403: errorResponse('Forbidden'),
      404: errorResponse('Flag or environment not found'),
    },
  },
  'GET /api/v1/audit-logs': {
    tags: ['Audit Logs'],
    summary: 'Query read-only audit logs scoped to owned projects',
    security: BEARER_SECURITY,
    parameters: [
      { name: 'flagId', in: 'query', schema: { type: 'string', format: 'uuid' } },
      { name: 'actor', in: 'query', schema: { type: 'string' } },
      { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
      { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
      { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
      {
        name: 'pageSize',
        in: 'query',
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
    ],
    responses: {
      200: { description: 'Paginated audit log entries' },
      401: errorResponse('Unauthorized'),
    },
  },
  'POST /v1/evaluate': {
    tags: ['SDK'],
    summary: 'Evaluate a single flag for a user context from in-memory ConfigCache',
    security: SDK_KEY_SECURITY,
    requestBody: jsonRequest({
      type: 'object',
      required: ['flagKey'],
      properties: {
        flagKey: { type: 'string' },
        user: { $ref: '#/components/schemas/SdkUserContext' },
        defaultValue: {},
      },
    }),
    responses: {
      200: {
        description: 'Evaluation result',
        content: jsonContent({ $ref: '#/components/schemas/EvaluationResult' }),
      },
      401: errorResponse('Invalid or revoked API key'),
      403: errorResponse('Admin key rejected on SDK endpoints'),
      429: errorResponse('Per-key rate limit exceeded'),
    },
  },
  'POST /v1/evaluate/all': {
    tags: ['SDK'],
    summary: 'Evaluate all non-archived flags for the key environment',
    security: SDK_KEY_SECURITY,
    requestBody: jsonRequest(
      {
        type: 'object',
        properties: { user: { $ref: '#/components/schemas/SdkUserContext' } },
      },
      false,
    ),
    responses: {
      200: { description: 'Map of evaluated flags keyed by flagKey with version' },
      401: errorResponse('Invalid or revoked API key'),
      403: errorResponse('Admin key rejected'),
      429: errorResponse('Rate limit exceeded'),
    },
  },
  'GET /v1/flags': {
    tags: ['SDK'],
    summary: 'Fetch full environment flag configuration for local evaluation',
    security: SDK_KEY_SECURITY,
    responses: {
      200: { description: 'Full environment configuration snapshot' },
      401: errorResponse('Invalid or revoked API key'),
      403: errorResponse('Admin key rejected'),
      429: errorResponse('Rate limit exceeded'),
    },
  },
  'GET /v1/stream': {
    tags: ['SDK'],
    summary: 'Subscribe to real-time flag update Server-Sent Events',
    description:
      'Authenticate with X-API-Key header or ?apiKey= query parameter (for browser EventSource). Emits connected, flag-updated, environment-deleted, and periodic : ping comments.',
    security: [{ apiKeyAuth: [] }, { apiKeyQuery: [] }],
    parameters: [
      {
        name: 'apiKey',
        in: 'query',
        description: 'Client or server SDK API key when headers cannot be set',
        schema: { type: 'string' },
      },
    ],
    responses: {
      200: {
        description: 'Server-Sent Events stream (text/event-stream)',
        content: { 'text/event-stream': { schema: { type: 'string' } } },
      },
      401: errorResponse('Invalid or revoked API key'),
      403: errorResponse('Admin key rejected'),
      429: errorResponse('Rate limit or max SSE connections exceeded'),
    },
  },
};

const OPENAPI_COMPONENTS: OpenAPIV3.ComponentsObject = {
  securitySchemes: {
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'JWT access token returned by /api/v1/auth/login',
    },
    apiKeyAuth: {
      type: 'apiKey',
      in: 'header',
      name: 'X-API-Key',
      description: 'Environment-scoped server or client SDK key',
    },
    apiKeyQuery: {
      type: 'apiKey',
      in: 'query',
      name: 'apiKey',
      description: 'Query fallback for EventSource SSE clients on GET /v1/stream',
    },
  },
  schemas: {
    ErrorResponse: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            details: { nullable: true },
          },
        },
      },
    },
    User: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        email: { type: 'string', format: 'email' },
        name: { type: 'string' },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
    AuthResponse: {
      type: 'object',
      properties: {
        user: { $ref: '#/components/schemas/User' },
        accessToken: { type: 'string' },
      },
    },
    VariantInput: {
      type: 'object',
      required: ['key', 'value', 'weight'],
      properties: {
        key: { type: 'string' },
        value: {},
        weight: { type: 'integer', minimum: 0, maximum: 100 },
      },
    },
    RuleCondition: {
      type: 'object',
      required: ['attribute', 'operator', 'value'],
      properties: {
        attribute: { type: 'string' },
        operator: {
          type: 'string',
          enum: [
            'equals',
            'notEquals',
            'in',
            'notIn',
            'contains',
            'startsWith',
            'endsWith',
            'gt',
            'lt',
          ],
        },
        value: {},
      },
    },
    RuleInput: {
      type: 'object',
      required: ['conditions'],
      properties: {
        priority: { type: 'integer', minimum: 0 },
        conditions: { type: 'array', items: { $ref: '#/components/schemas/RuleCondition' } },
        serveValue: { nullable: true },
        serveVariant: { type: 'string', nullable: true },
        rolloutPercentage: { type: 'integer', minimum: 0, maximum: 100, nullable: true },
      },
    },
    SdkUserContext: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        attributes: { type: 'object', additionalProperties: true },
      },
    },
    EvaluationResult: {
      type: 'object',
      required: ['value', 'variant', 'reason'],
      properties: {
        value: { nullable: true },
        variant: { type: 'string', nullable: true },
        reason: {
          type: 'string',
          enum: ['DISABLED', 'RULE_MATCH', 'ROLLOUT', 'VARIANT', 'DEFAULT', 'ERROR'],
        },
      },
    },
  },
};

export const registerSwagger = fp(async function registerSwagger(app: FastifyInstance) {
  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'Feature Flag Service API',
        version: '0.1.0',
        description:
          'Management API (/api/v1) and low-latency SDK evaluation & SSE API (/v1) for the Feature Flag Service.',
      },
      tags: [
        { name: 'Health', description: 'Service and database readiness' },
        { name: 'Auth', description: 'JWT user authentication and logout' },
        { name: 'Projects', description: 'Project lifecycle management' },
        { name: 'Environments', description: 'Per-project environment management' },
        { name: 'API Keys', description: 'Scoped key generation, verification, and revocation' },
        { name: 'Flags', description: 'Feature flags, variants, targeting rules, and rollout' },
        { name: 'Analytics', description: 'Flag evaluation aggregation and breakdown' },
        { name: 'Audit Logs', description: 'Immutable read-only change history' },
        { name: 'SDK', description: 'SDK evaluation and real-time Server-Sent Events' },
      ],
      components: OPENAPI_COMPONENTS,
    },
    transformObject(documentObject) {
      if (!('openapiObject' in documentObject)) {
        return documentObject.swaggerObject;
      }
      const doc = documentObject.openapiObject as OpenAPIV3.Document;
      if (!doc.paths) {
        return doc;
      }

      const methods: HttpMethod[] = ['get', 'post', 'put', 'patch', 'delete'];
      for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
        if (!pathItem) continue;
        for (const method of methods) {
          const operation = pathItem[method];
          if (!operation) continue;
          const spec = OPERATION_SPECS[`${method.toUpperCase()} ${pathKey}`];
          if (!spec) continue;
          operation.tags = spec.tags;
          operation.summary = spec.summary;
          if (spec.description) operation.description = spec.description;
          if (spec.security) operation.security = spec.security;
          if (spec.parameters) operation.parameters = spec.parameters;
          if (spec.requestBody) operation.requestBody = spec.requestBody;
          operation.responses = spec.responses;
        }
      }

      return doc;
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
    },
  });
});
