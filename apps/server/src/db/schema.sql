-- ORULINK 认证模块 —— SQLite 表结构
-- 幂等：全部使用 IF NOT EXISTS，可重复执行

PRAGMA foreign_keys = ON;

-- ── 用户 ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id             TEXT    PRIMARY KEY,
  name           TEXT    NOT NULL,
  -- 学号：登录标识之一，同时是校园身份的唯一凭证
  student_no     TEXT    NOT NULL,
  -- 邮箱：登录标识之一
  email          TEXT    NOT NULL,
  phone          TEXT    NOT NULL,
  -- 密码哈希，格式 scrypt$N$r$p$salt$hash，绝不出现在任何响应中
  password_hash  TEXT    NOT NULL,
  avatar_url     TEXT,
  -- active | pending | disabled
  status         TEXT    NOT NULL DEFAULT 'active',
  email_verified INTEGER NOT NULL DEFAULT 0,
  -- 密码最后修改时间，改密后用于吊销所有存量 refresh token
  password_changed_at TEXT NOT NULL,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);

-- 学号唯一（不区分大小写，统一存小写规范化后的值）
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_student_no ON users (student_no);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users (phone);

-- ── 验证码 ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS verification_codes (
  id           TEXT    PRIMARY KEY,
  -- 归属用户；发送阶段可能尚未注册，此时为空
  user_id      TEXT    REFERENCES users (id) ON DELETE CASCADE,
  -- 接收方标识（学号或邮箱，归一化后的小写值）
  target       TEXT    NOT NULL,
  -- reset_password | bind_email | bind_phone
  purpose      TEXT    NOT NULL,
  -- 只存验证码哈希，绝不存明文
  code_hash    TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL,
  consumed_at  TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_codes_target ON verification_codes (target, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_codes_user ON verification_codes (user_id, purpose);

-- ── Refresh token ───────────────────────────────────────────────────
-- 只存 SHA-256 哈希；登出 / 改密时置 revoked_at 即可服务端吊销
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id            TEXT    PRIMARY KEY,
  user_id       TEXT    NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  jti           TEXT    NOT NULL UNIQUE,
  token_hash    TEXT    NOT NULL,
  expires_at    TEXT    NOT NULL,
  revoked_at    TEXT,
  -- 刷新令牌轮换：记录本令牌被哪个后继令牌替换
  replaced_by   TEXT,
  user_agent    TEXT,
  ip_address    TEXT,
  created_at    TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens (user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_refresh_expires ON refresh_tokens (expires_at);

-- ── 认证审计日志 ────────────────────────────────────────────────────
-- 用于排查登录异常、识别撞库；只记录标识与结果，不记录口令
CREATE TABLE IF NOT EXISTS auth_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT,
  event       TEXT    NOT NULL,
  identifier  TEXT,
  outcome     TEXT    NOT NULL,
  ip_address  TEXT,
  user_agent  TEXT,
  detail      TEXT,
  created_at  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_user ON auth_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_event ON auth_events (event, created_at DESC);

-- 可撤销业务登录会话：旧无 sessionId 的 JWT 仍兼容认证，但不得控制硬件。
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id, revoked_at);
