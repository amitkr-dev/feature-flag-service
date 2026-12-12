import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiError } from '../src/api/client';

describe('Dashboard API client', () => {
  it('attaches Bearer token and parses JSON responses', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ projects: [{ id: 'p1', name: 'Demo' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const onUnauthorized = vi.fn();
    const api = createApiClient({
      baseUrl: '/api/v1',
      getToken: () => 'jwt-token-123',
      onUnauthorized,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const res = await api.listProjects();
    expect(res.projects).toHaveLength(1);
    expect(onUnauthorized).not.toHaveBeenCalled();

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer jwt-token-123');
  });

  it('calls onUnauthorized on 401 and throws typed ApiError', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Invalid or expired access token',
              details: null,
            },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
    );

    const onUnauthorized = vi.fn();
    const api = createApiClient({
      baseUrl: '/api/v1',
      getToken: () => 'expired-jwt',
      onUnauthorized,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(api.listProjects()).rejects.toMatchObject({
      name: 'ApiError',
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Invalid or expired access token',
    } satisfies Partial<ApiError>);

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not invoke onUnauthorized on failed login 401', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'Invalid email or password', details: null },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
    );

    const onUnauthorized = vi.fn();
    const api = createApiClient({
      baseUrl: '/api/v1',
      getToken: () => null,
      onUnauthorized,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(api.login('a@b.com', 'wrong')).rejects.toThrow('Invalid email or password');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
