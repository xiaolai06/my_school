import {
  API_ERROR_MESSAGES,
  type ApiErrorCode,
  type ApiFailure,
  type ApiSuccess,
} from '@orulink/shared';

/**
 * 应用级错误。
 *
 * 约定：路由 / service 层只抛 ApiError，由全局错误中间件统一序列化成
 * `{ ok:false, error:{ code, message, fields? } }`，保证所有错误响应形状一致。
 */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly fields: Record<string, string> | undefined;

  constructor(
    code: ApiErrorCode,
    options: { status?: number; message?: string; fields?: Record<string, string> } = {},
  ) {
    super(options.message ?? API_ERROR_MESSAGES[code]);
    this.name = 'ApiError';
    this.code = code;
    this.status = options.status ?? defaultStatusFor(code);
    this.fields = options.fields;
  }

  toResponse(): ApiFailure {
    return {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        ...(this.fields ? { fields: this.fields } : {}),
      },
    };
  }
}

/** 错误码 → HTTP 状态码的默认映射。 */
function defaultStatusFor(code: ApiErrorCode): number {
  switch (code) {
    case 'VALIDATION_FAILED':
    case 'WEAK_PASSWORD':
    case 'CODE_INVALID':
    case 'IDENTITY_MISMATCH':
      return 400;

    case 'SESSION_REVOKED':
    case 'UNAUTHORIZED':
    case 'TOKEN_EXPIRED':
    case 'TOKEN_INVALID':
      return 401;

    case 'FORBIDDEN':
      return 403;

    case 'MEDIA_INVALID':
      return 422;
    case 'UPLOAD_TOO_LARGE':
      return 413;
    case 'STORAGE_QUOTA_EXCEEDED':
    case 'CURSOR_EXPIRED':
      return 409;

    case 'VERSION_CONFLICT':
    case 'IDEMPOTENCY_CONFLICT':
    case 'STUDENT_NO_TAKEN':
    case 'EMAIL_TAKEN':
    case 'PHONE_TAKEN':
    case 'IDENTITY_NOT_FOUND':
      return 409;

    case 'INVALID_CREDENTIALS':
    case 'ACCOUNT_DISABLED':
    case 'ACCOUNT_NOT_READY':
    case 'CODE_EXPIRED':
    case 'CODE_ATTEMPTS_EXCEEDED':
      return 400;

    case 'RATE_LIMITED':
      return 429;

    case 'NOT_FOUND':
      return 404;

    case 'INTERNAL_ERROR':
    default:
      return 500;
  }
}

export function ok<T>(data: T): ApiSuccess<T> {
  return { ok: true, data };
}
