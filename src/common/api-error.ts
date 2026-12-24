import { HttpException, HttpStatus } from '@nestjs/common';

const STATUS_NAMES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  409: 'Conflict',
  410: 'Gone',
  403: 'Forbidden',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  429: 'Too Many Requests',
};

// Error body the frontend switches on: Nest's default shape plus a stable
// machine-readable `code` (never match on `message`) and optional
// `attemptsLeft` / `retryAfterSeconds` (see ApiErrorBody in the frontend's
// types/proposed.ts).
export function apiError(
  status: HttpStatus,
  code: string,
  message: string,
  extra: { attemptsLeft?: number; retryAfterSeconds?: number; reason?: string; blockIds?: string[] } = {},
) {
  return new HttpException(
    { statusCode: status, error: STATUS_NAMES[status] ?? 'Error', message, code, ...extra },
    status,
  );
}
