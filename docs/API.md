# API 接口文档

> 基础地址：`/api/auth`　　所有接口均返回统一包络

## 统一响应包络

**成功**

```json
{ "ok": true, "data": { } }
```

**失败**

```json
{
  "ok": false,
  "error": {
    "code": "STUDENT_NO_TAKEN",
    "message": "该学号已注册，请直接登录",
    "fields": { "studentNo": "该学号已注册，请直接登录" }
  }
}
```

`fields` 仅在校验类错误中出现，key 为字段名，可直接映射到表单控件。
**包括 404 与 500 在内的所有错误都遵循此形状**，前端只需一处分支判断。

## 错误码

| 错误码 | HTTP | 含义 |
| --- | --- | --- |
| `VALIDATION_FAILED` | 400 | 入参校验失败，见 `fields` |
| `UNAUTHORIZED` | 401 | 未携带令牌 |
| `TOKEN_EXPIRED` | 401 | access token 已过期（前端应静默刷新后重放） |
| `TOKEN_INVALID` | 401 | 令牌无效 / 已吊销 |
| `STUDENT_NO_TAKEN` | 409 | 学号已注册 |
| `EMAIL_TAKEN` | 409 | 邮箱已被使用 |
| `PHONE_TAKEN` | 409 | 手机号已被使用 |
| `IDENTITY_NOT_FOUND` | 409 | 该学号/邮箱尚未注册 |
| `INVALID_CREDENTIALS` | 400 | 凭据不正确（**不区分账号是否存在**） |
| `ACCOUNT_DISABLED` | 400 | 账号已停用 |
| `ACCOUNT_NOT_READY` | 400 | 账号未激活 |
| `CODE_INVALID` | 400 | 验证码不正确或已消费 |
| `CODE_EXPIRED` | 400 | 验证码已过期 |
| `CODE_ATTEMPTS_EXCEEDED` | 400 | 验证码错误次数过多 |
| `WEAK_PASSWORD` | 400 | 密码强度不足 / 与旧密码相同 |
| `RATE_LIMITED` | 429 | 触发限流，`message` 含重试秒数 |
| `NOT_FOUND` | 404 | 接口不存在 |
| `INTERNAL_ERROR` | 500 | 服务端异常 |

## 令牌机制

| 令牌 | 位置 | 有效期 | 说明 |
| --- | --- | --- | --- |
| access token | 响应体 `data.accessToken` | 15m | 请求时放 `Authorization: Bearer <token>` |
| refresh token | httpOnly Cookie `orulink_rt` | 7d | `path=/api/auth`，`SameSite=Lax` |

- 勾选「记住我」时才下发长生命周期 Cookie，否则为会话 Cookie
- refresh token 在服务端以 SHA-256 存储，可被主动吊销
- **每次刷新都会轮换令牌**，旧令牌立即作废
- **改密会吊销该用户全部 refresh token**，所有设备强制重新登录

---

## POST /register

注册。**注册成功即视为已登录**，直接下发完整会话。

**请求体**

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `name` | string | 2–30 字符 |
| `studentNo` | string | 8–12 位纯数字 |
| `email` | string | 合法邮箱（**不限制域名**，gmail/qq/163 均可） |
| `phone` | string | 11 位中国大陆手机号 |
| `password` | string | 8–64 位，须同时含字母与数字，且非弱口令 |
| `agreedToTerms` | true | 必须为 `true` |

**成功响应 200**

```json
{
  "ok": true,
  "data": {
    "user": {
      "id": "uuid", "name": "罗同学", "studentNo": "20240012",
      "email": "20240012@orulink.edu.cn", "phone": "13800138000",
      "avatarUrl": null, "status": "active", "emailVerified": false,
      "createdAt": "2026-09-30T07:16:00.000Z"
    },
    "accessToken": "eyJ…",
    "accessTokenExpiresAt": 1788000000000
  }
}
```

**失败**：`VALIDATION_FAILED` / `STUDENT_NO_TAKEN` / `EMAIL_TAKEN` / `PHONE_TAKEN` / `RATE_LIMITED`

> 响应中**绝不会**出现 `password_hash`（端到端测试对此有断言）。

---

## POST /login

**请求体**

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `identifier` | string | 学号或邮箱 |
| `password` | string | — |
| `rememberMe` | boolean | 缺省 `false` |

**成功响应 200**：同 `/register`（含 `user` + 令牌）

**失败**：`INVALID_CREDENTIALS` / `ACCOUNT_DISABLED` / `ACCOUNT_NOT_READY` / `RATE_LIMITED`

> **安全设计**：账号不存在时也会执行一次 scrypt 校验以抹平时序差异，
> 且返回与「密码错误」完全相同的响应，避免通过响应时间或错误码枚举学号。

---

## POST /refresh

用 httpOnly Cookie 中的 refresh token 换新会话。**前端在收到 `TOKEN_EXPIRED` 时自动调用。**

**请求体**：无（凭证由 Cookie 携带）
**成功响应 200**：同 `/login`
**失败**：`TOKEN_INVALID` / `TOKEN_EXPIRED` / `UNAUTHORIZED`

---

## POST /logout

吊销当前 refresh token 并清除 Cookie。**幂等** —— 令牌本就无效时仍返回成功。

**成功响应 200**

```json
{ "ok": true, "data": { "loggedOut": true } }
```

---

## POST /forgot-password/code

发送重置密码验证码。

**请求体**

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `identifier` | string | 学号或邮箱 |

**成功响应 200**

```json
{
  "ok": true,
  "data": {
    "devCode": "418302",
    "cooldownSeconds": 60
  }
}
```

> `devCode` **仅在开发模式出现**（`EXPOSE_VERIFICATION_CODE=true`）。生产环境该项被强制为 false，
> 验证码通过真实邮件 / 短信下发，响应中不含该字段。

**失败**：`IDENTITY_NOT_FOUND` / `RATE_LIMITED`（重发冷却期内）

---

## POST /reset-password

校验验证码并重置密码。**成功后直接下发新会话**（用户无需再登录一次）。

**请求体**

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `identifier` | string | 学号或邮箱（须与获取验证码时一致） |
| `code` | string | 6 位数字 |
| `password` | string | 同注册规则，且不得与旧密码相同 |

**成功响应 200**：同 `/login`，并额外含 `"passwordReset": true`

**失败**：`IDENTITY_NOT_FOUND` / `CODE_INVALID` / `CODE_EXPIRED` /
`CODE_ATTEMPTS_EXCEEDED` / `WEAK_PASSWORD` / `RATE_LIMITED`

> 验证码**一次性**：校验成功后立即消费，重复使用返回 `CODE_INVALID`。
> 错误累计 5 次即作废，需重新获取。

---

## GET /me

获取当前登录用户。**需 `Authorization: Bearer <accessToken>`。**

**成功响应 200**

```json
{ "ok": true, "data": { "user": { "id": "…", "studentNo": "20240012", "…": "…" } } }
```

**失败**：`UNAUTHORIZED` / `TOKEN_EXPIRED` / `TOKEN_INVALID`

---

## GET /health

健康检查，无需认证。返回进程运行时间、数据库连通性与版本。

```json
{
  "ok": true,
  "data": {
    "status": "ok", "uptimeSeconds": 235,
    "database": "ready", "timestamp": "2026-09-30T07:19:52.626Z",
    "version": "0.1.0"
  }
}
```

---

## 限流说明

分桶键为 `动作:账号标识:IP`，各端点配额独立：

| 端点 | 默认配额 | 窗口 |
| --- | --- | --- |
| 通用接口 | 60 | 1 分钟 |
| `/login` | 10 | 5 分钟 |
| `/register` | 20 | 5 分钟 |
| `/forgot-password/code` | 10 | 5 分钟 |
| `/reset-password` | 10 | 5 分钟 |

超过配额返回 `429` + `RATE_LIMITED`，`message` 中含具体重试秒数。
所有值均可通过 `.env` 覆盖。

> 采用「动作 + 账号 + IP」而非仅按 IP，是为了同时满足两个诉求：
> 既不因校园网 NAT 把整栋楼一起锁死，又能对同一账号的撞库尝试单独收紧。
