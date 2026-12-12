export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (message = 'Resource not found', details: unknown = null) =>
  new AppError(404, 'NOT_FOUND', message, details);

export const badRequest = (message: string, details: unknown = null) =>
  new AppError(400, 'VALIDATION_ERROR', message, details);

export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, 'UNAUTHORIZED', message);

export const forbidden = (message = 'You do not have permission to access this resource') =>
  new AppError(403, 'FORBIDDEN', message);

export const conflict = (message: string, details: unknown = null) =>
  new AppError(409, 'CONFLICT', message, details);

export const tooManyRequests = (message = 'Rate limit exceeded', details: unknown = null) =>
  new AppError(429, 'RATE_LIMIT_EXCEEDED', message, details);

export interface ErrorBody {
  error: { code: string; message: string; details: unknown };
}

export function errorBody(code: string, message: string, details: unknown = null): ErrorBody {
  return { error: { code, message, details } };
}
