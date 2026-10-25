/**
 * ORULINK 认证模块 —— 领域模型与 API 契约类型。
 *
 * 该文件同时被 server（Node/ESM）与 web（浏览器）引用，
 * 因此只允许出现类型与纯常量，不得引入任何运行时依赖。
 */

/** 用户状态。 */
export const USER_STATUS = ['active', 'pending', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUS)[number];

/** 验证码用途。 */
export const CODE_PURPOSE = ['reset_password', 'bind_email', 'bind_phone'] as const;
export type CodePurpose = (typeof CODE_PURPOSE)[number];

/** 对外暴露的用户信息（绝不含 password_hash）。 */
export interface PublicUser {
  id: string;
  name: string;
  studentNo: string;
  email: string;
  phone: string | null;
  avatarUrl: string | null;
  status: UserStatus;
  emailVerified: boolean;
  createdAt: string;
}

/** 登录成功后的令牌对。 */
export interface TokenPair {
  accessToken: string;
  /**
   * access token 的过期时间（毫秒时间戳）。
   * refreshToken 本身通过 httpOnly Cookie 下发，不出现在响应体中。
   */
  accessTokenExpiresAt: number;
}

/** 统一响应包络。 */
export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiFailure {
  ok: false;
  error: {
    /** 机器可读错误码，前端据此做分支（如 TOKEN_EXPIRED → 触发刷新）。 */
    code: ApiErrorCode;
    /** 面向用户的中文提示。 */
    message: string;
    /** 字段级校验错误，key 为字段名。 */
    fields?: Record<string, string>;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/**
 * 错误码表。
 * 命名规则：领域_原因，全大写。
 */
export const API_ERROR_CODES = [
  // 通用
  'VALIDATION_FAILED',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'SESSION_REVOKED',
  'FORBIDDEN',
  'CURSOR_EXPIRED',
  'MEDIA_INVALID',
  'UPLOAD_TOO_LARGE',
  'STORAGE_QUOTA_EXCEEDED',

  // 注册
  'STUDENT_NO_TAKEN',
  'EMAIL_TAKEN',
  'PHONE_TAKEN',
  'WEAK_PASSWORD',

  // 登录
  'INVALID_CREDENTIALS',
  'ACCOUNT_DISABLED',
  'ACCOUNT_NOT_READY',

  // 令牌
  'TOKEN_EXPIRED',
  'TOKEN_INVALID',
  'UNAUTHORIZED',

  // 验证码 / 找回密码
  'CODE_INVALID',
  'CODE_EXPIRED',
  'CODE_ATTEMPTS_EXCEEDED',
  'IDENTITY_NOT_FOUND',
  'IDENTITY_MISMATCH',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** 错误码 → 默认中文文案（server 端兜底文案，web 端可覆盖）。 */
export const API_ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  VALIDATION_FAILED: '提交的信息有误，请检查后重试',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  INTERNAL_ERROR: '服务出现异常，请稍后重试',
  NOT_FOUND: '请求的资源不存在',
  VERSION_CONFLICT: '记录已更新，请刷新后再试',
  IDEMPOTENCY_CONFLICT: '相同请求标识不能用于不同内容',
  SESSION_REVOKED: '登录会话已失效，请重新登录',
  FORBIDDEN: '没有权限执行此操作',
  CURSOR_EXPIRED: '浏览位置已失效，请重新加载',
  MEDIA_INVALID: '图片格式或内容无效',
  UPLOAD_TOO_LARGE: '图片超过大小限制',
  STORAGE_QUOTA_EXCEEDED: '私人图片存储空间不足',

  STUDENT_NO_TAKEN: '该学号已注册，请直接登录',
  EMAIL_TAKEN: '该邮箱已被使用',
  PHONE_TAKEN: '该手机号已被使用',
  WEAK_PASSWORD: '密码强度不足',

  INVALID_CREDENTIALS: '学号/邮箱或密码不正确',
  ACCOUNT_DISABLED: '账号已被停用，请联系管理员',
  ACCOUNT_NOT_READY: '账号尚未激活',

  TOKEN_EXPIRED: '登录状态已过期，请重新登录',
  TOKEN_INVALID: '登录凭证无效',
  UNAUTHORIZED: '请先登录',

  CODE_INVALID: '验证码不正确',
  CODE_EXPIRED: '验证码已过期，请重新获取',
  CODE_ATTEMPTS_EXCEEDED: '验证码错误次数过多，请重新获取',
  IDENTITY_NOT_FOUND: '该学号/邮箱尚未注册',
  IDENTITY_MISMATCH: '账号信息与验证码不匹配',
};

/** 各端点的请求体类型。 */
export interface RegisterRequest {
  name: string;
  studentNo: string;
  email: string;
  phone: string;
  password: string;
  agreedToTerms: true;
}

export interface LoginRequest {
  /** 学号或邮箱。 */
  identifier: string;
  password: string;
  rememberMe: boolean;
}

export interface SendResetCodeRequest {
  /** 学号或邮箱。 */
  identifier: string;
}

export interface ResetPasswordRequest {
  identifier: string;
  code: string;
  password: string;
}

export interface RefreshRequest {
  /** refreshToken 由 httpOnly Cookie 携带，请求体无需传递。 */
  rememberMe?: boolean;
}

export interface HealthReport {
  status: 'ok';
  uptimeSeconds: number;
  database: 'ready';
  timestamp: string;
  version: string;
}
