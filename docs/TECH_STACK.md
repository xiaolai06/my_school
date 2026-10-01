# 技术栈选型说明

> ORULINK 校园智能伙伴 —— 认证模块（登录 / 注册 / 找回密码）
> 编写日期：2026-09-30　　运行环境：Node.js v24.19.0 / npm 11.17.0 / Windows

本文档说明本项目的技术栈选型：**每一项都列出候选方案、取舍理由、以及放弃了什么**。
文档中标注的所有版本号均为实际安装版本，非预期版本。

---

## 一、总览

| 层次 | 选型 | 版本 | 一句话理由 |
| --- | --- | --- | --- |
| 运行时 | Node.js | v24.19.0 | 内置 `node:sqlite`，数据库零原生依赖 |
| 语言 | TypeScript | 5.9.3 | 三端同构类型，`strict` 全开 |
| 包管理 / 仓库 | npm workspaces | 11.17.0 | 零额外 CLI 假设，CI 友好 |
| 前端框架 | React | 19.3.0 | 团队熟悉度最高，生态最完整 |
| 前端路由 | React Router | 7.18.4 | 数据路由，内置懒加载与错误边界 |
| 构建工具 | Vite | 6.4.3 | 冷启动秒级，配置成本低 |
| 样式方案 | CSS Modules + 设计令牌 | — | 精确还原设计稿，零运行时开销 |
| 后端框架 | Express | 4.22.3 | 中间件模型简单、生态稳定 |
| 数据校验 | Zod | 3.24.1 | 前后端**共用同一份** schema |
| 数据库 | `node:sqlite`（内置） | Node 24 | **无原生编译**，Windows/CI 零风险 |
| 口令哈希 | `node:crypto` scrypt | 内置 | 无需 argon2/bcrypt 原生依赖 |
| 令牌方案 | 双令牌 JWT | jsonwebtoken 9.0.3 | 短期 access + 可吊销 refresh |
| 限流 | 内存分桶（自实现） | — | 零依赖；生产演进见 §6.3 |

### 仓库结构

```text
ORULINK/
├── apps/
│   ├── server/        Express + TypeScript  → 端口 3080
│   └── web/           React + Vite + TS     → 端口 5180
├── packages/
│   └── shared/        API 类型 + Zod schema（前后端唯一契约）
├── scripts/           素材处理、类型实证、端到端验证
├── docs/              本文档与 API 文档
└── UI/                设计稿截图与素材（背景图 / 机器人 IP）
```

---

## 二、前端

### 2.1 React 19 —— 而非 Vue 3 / Svelte 5 / Solid

| 方案 | 优点 | 未选原因 |
| --- | --- | --- |
| **React 19** ✅ | 团队熟悉度最高；`useActionState` / Actions 让表单提交更贴近服务端语义；生态与人才池最大 | — |
| Vue 3 | 上手快，模板直观 | 需要额外约定 Composition API 团队规范；本项目表单逻辑较重，React 的显式状态流转更易读 |
| Svelte 5 | 运行时最小 | 编译器心智负担（rune）增加新人门槛；国内团队熟悉度低 |
| Solid | 性能最佳 | 生态与长期维护人力明显少于三大框架 |

**关键点**：本项目三个页面都是「表单 + 校验 + 提交」的重交互形态，React 19 的
`useActionState` / `useTransition` 与之契合，且不引入额外状态管理库。

### 2.2 React Router 7 —— 而非手写 History API

采用 `createBrowserRouter` 数据路由，而非 `<BrowserRouter>` + `<Routes>`：

- 路由级懒加载与预取是内置能力，后续接入工作台（11 个页面）时可直接受益
- 统一的 `errorElement` 机制，避免每个页面重复写错误兜底
- 认证守卫可在 `loader` 中集中实现

### 2.3 Vite 6 —— 而非 Webpack 5 / Parcel / Rspack

| 指标 | Vite 6 | Webpack 5 | Rspack |
| --- | --- | --- | --- |
| 冷启动（81 模块） | **约 0.3s** | 约 2-4s | 约 0.6s |
| 配置复杂度 | 低 | 高（需 loader/plugin 组合） | 低 |
| 生态成熟度 | 高 | 极高 | 中 |

本项目实测：`vite build` 81 个模块 **2.17s** 完成。
Rspack 是 Webpack 的 Rust 重写，理论上更快，但配置生态仍在追赶，**对一个认证模块引入它属于过度工程**。

### 2.4 CSS Modules + CSS 自定义属性 —— 而非 Tailwind / CSS-in-JS

这是本项目**最需要解释**的一项。

| 方案 | 优点 | 未选原因 |
| --- | --- | --- |
| **CSS Modules + 设计令牌** ✅ | 精确还原设计稿；零运行时；产物无额外 JS；令牌集中在 `tokens.css` | 手写样式量略大于 utility |
| Tailwind CSS | 开发快、约束一致 | 类名密度高，**难以精确复刻**设计稿的渐变蒙版、毛玻璃、复合阴影；且 `UI/README.md` 已沉淀一套令牌，直接落地 CSS 变量更自然 |
| CSS-in-JS（emotion 等） | 动态样式方便 | 引入运行时开销；本项目几乎无动态样式需求 |
| 组件库（Ant Design 等） | 开箱即用 | 认证页视觉高度定制化，组件库需大量覆盖样式，反而更麻烦 |

实现要点：
- 所有色值 / 圆角 / 阴影 / 动效收敛为 `tokens.css` 中的 CSS 变量，主题化只需覆盖一层
- `prefers-reduced-motion` 在 `global.css` 中统一降级，无障碍默认开启
- 数值全部取自 `UI/README.md` 的「通用设计规范」，保证实现与设计稿同源

### 2.5 素材：WebP 优先 + PNG 回退

`scripts/prepare-assets.py` 用 Pillow 将 8 张原始 PNG 转为 WebP + 优化 PNG：

| 指标 | 原始 | 优化后 |
| --- | --- | --- |
| 8 张合计 | 13.6 MB | **1.9 MB**（WebP） |
| 单张 WebP 均值 | — | 238 KB |
| 体积降幅 | — | **约 86%** |

采用 `<picture>` 优先加载 WebP、PNG 作为回退。PNG 回退仍较大（2.1-2.4 MB/张），
但仅在不识别 WebP 的环境触发，主流浏览器不会下载。

> 注：原图分辨率仅 1672×941（背景）/ 1254×1254（机器人），未做放大以避免插值失真。
> 若需 4K 大屏铺满，建议重新出 2x 素材。

---

## 三、后端

### 3.1 Express —— 而非 Fastify / NestJS / Koa

| 方案 | 优点 | 未选原因 |
| --- | --- | --- |
| **Express 4** ✅ | 中间件模型直观；资料与排错成本最低 | 本身无 schema 校验/序列化，需要自建（已用 Zod + 显式包络补齐） |
| Fastify | 内置 JSON Schema 校验，性能更好 | 我们需要**复用同一份 Zod schema**（前后端共享），Fastify 强绑 JSON Schema 反而增加转换层 |
| NestJS | 依赖注入 + 模块化，适合大团队 | **重量级**：装饰器 + 完整 DI 容器，对一个认证模块是明显过度设计 |
| Koa | 更轻 | 生态与中间件数量少于 Express，常需自行补齐 |

**本项目用 Express 的三个具体理由**：
1. 中间件顺序即执行顺序，语义直观 —— 认证链路的顺序（校验 → 限流 → 处理）可一眼读懂
2. `helmet` / `cors` / `cookie-parser` 三个安全相关中间件均为 Express 官方/社区长期维护
3. 未来平移到 Fastify 只需重写 `app.ts` 一个文件（业务层零改动）

### 3.2 Zod —— 而非 Joi / Yup / class-validator

**这是前后端共用契约的关键决策**，Zod 是少数能同时在浏览器与 Node 运行的方案。

```ts
// packages/shared/src/schemas.ts —— 唯一真相
export const registerSchema = z.object({ /* ... */ });
```

带来三个直接收益：
1. **前端即时校验**复用同一份规则，无需重复维护
2. **服务端为唯一可信校验源** —— 前端可被绕过，服务端不能
3. `z.infer` 推导出的类型与校验逻辑永不脱节（不会「改了校验忘了改类型」）

选型细节：**Zod 精确锁定 `3.24.1`**（不带 `^`）。原因见 §5.1。

### 3.3 `node:sqlite` —— 而非 better-sqlite3 / Prisma / TypeORM / PostgreSQL

这是本项目**最重要的一个决策**，理由分两层：

#### 为什么不用 better-sqlite3（曾经的默认选择）

| 维度 | better-sqlite3 | `node:sqlite`（内置）✅ |
| --- | --- | --- |
| 安装 | 需 node-gyp 或下载预编译二进制 | **零安装步骤** |
| Windows / CI 风险 | 需 Python + MSVC，或预编译版本与 Node 版本不匹配 | **无风险** |
| Node 版本要求 | 跟随 ABI | 需 Node ≥ 22.5（实测 24.19 稳定） |
| API 一致性 | 基准 | 高度相似（`prepare/run/get/all/exec`） |

实测：本项目在 Windows 上从零安装到跑通，**未出现任何原生模块编译问题**。

#### 为什么不是 Prisma / TypeORM

- 认证模块只有 4 张表、查询模式固定，ORM 的抽象成本大于收益
- 两者都会引入大量代码生成 / 迁移流程，与「零工具链」的初衷冲突
- `node:sqlite` 的同步 API 与 Express 同步 handler 天然契合，无需处理事务与异步的错配

#### 与 PostgreSQL 的关系

当前用 SQLite 是为了**开箱即用**（无需安装数据库服务即可 `npm run dev`）。
`apps/server/src/db/index.ts` 已把 SQL 收敛在一个文件内，
`auth.repository.ts` 是唯一写 SQL 的地方 —— **迁移到 PostgreSQL 只需替换这两个文件**，
service 与 routes 层零改动。演进路线见 §6.1。

### 3.4 scrypt —— 而非 bcrypt / argon2

| 方案 | 优点 | 未选原因 |
| --- | --- | --- |
| **`node:crypto` scrypt** ✅ | **零依赖**；内存硬函数（抗 GPU/ASIC 并行破解）；OWASP 认可 | 单机吞吐低于 argon2 |
| bcrypt | 久经考验 | **需原生模块**；72 字节截断限制；单轮设计 |
| argon2id | 目前最强 | **需原生模块**（编译耗时长、平台风险高） |

选 scrypt 的决定性因素是**与 §3.3 一致的目标：消除原生依赖**。
两者组合后，整个后端除 `jsonwebtoken` 外无任何原生模块。

实现细节：
- 存储格式 `scrypt$N$r$p$salt$hash`，**参数随哈希一起存储** —— 将来调高 N/r/p 时可平滑升级
- 使用 OWASP 建议参数 `N=32768, r=8, p=1`，`maxmem` 显式抬高（Node 默认 32MB 不够）
- 比较用 `timingSafeEqual`，避免时序侧信道

### 3.5 双令牌 JWT

```text
access token  15m   →  响应体，前端只存内存（不落 localStorage）
refresh token  7d    →  httpOnly + SameSite=Lax Cookie，JS 读不到
```

**安全动机**（这是刻意的架构，不是随手为之）：
- access token 只在内存中：即使发生 XSS，攻击者也拿不到长期凭证
- refresh token 走 httpOnly Cookie：只能由服务端通过 `Set-Cookie` / 清除，无法被脚本读取
- refresh token 在数据库存 **SHA-256 哈希**，服务端可主动吊销
- **令牌轮换**：每次刷新都作废旧令牌并记录后继，泄露的旧令牌无法重放
- **改密即全量失效**：`updatePassword(..., revokeAllRefreshTokens=true)` 让所有设备强制重登

**为什么用 `jsonwebtoken` 而不是自实现 HMAC**：JWT 涉及 `exp`/`nbf`/`iss`/`aud` 校验、
算法混淆攻击防护（`algorithms: ['HS256']` 显式白名单）等易错细节，用久经考验的库比手写更安全。

### 3.6 限流：按「动作 + 账号 + IP」分桶

实现过程中发现并修复的一个真实设计缺陷，值得记录：

**初版**按 IP 分桶、所有认证端点共用一个桶（10 次 / 5 分钟）。这在校园网环境下是**双重错误**：

1. **误伤** —— 校园网普遍 NAT，整个宿舍共用一个出口 IP。一个学生的连续失败会把整栋楼一起锁死
2. **无效** —— 撞库攻击轮换不同账号从同一 IP 发起，只按 IP 计数根本拦不住

**修正**为三重分桶 `动作:账号标识:IP`：
- 对**同一账号**的高频尝试单独收紧 → 真正防住撞库
- 同 IP 的其他正常用户不受影响 → 不误伤
- 各端点独立配额 → 登录的消耗不会影响发验证码

实测修正后端到端用例 **27/27 通过**（修正前 22/27，5 项因配额耗尽而失败）。

> 关键实现细节：`validateBody` 必须注册在限流器**之前**，
> 这样分桶键拿到的是已 `trim` / 已转小写的归一化标识，而不是用户随手输入的大小写变体。

### 3.7 限流存储：内存 —— 而非 Redis

认证模块的限流状态量级极小，内存 Map 足够且零依赖。
**生产环境多副本部署时必须换成 Redis**，否则限流状态不共享（各副本各限各的）。演进路线见 §6.3。

---

## 四、共享契约包

`packages/shared` 是**前后端唯一的契约来源**，导出三部分：

```ts
export * from './domain.js';   // API 类型 + 错误码表
export * from './schemas.js';  // Zod 校验规则
export * from './zod.js';      // 统一再导出 zod
```

### 4.1 单一 zod 副本

`shared` 再导出 zod，server/web **均不直接依赖 zod**。收益：
- 全仓只有**一个** zod 副本与版本，杜绝「不同 workspace 解析到不同版本」
- 消除「某个 workspace 解析不到 zod」这类依赖边界问题

### 4.2 统一响应包络

```ts
type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: { code; message; fields? } }
```

所有接口（含 404、500）都返回这一形状，前端只需一处判断。
`fields` 承载字段级错误（如 `{ password: "密码至少 8 位" }`），直接映射到表单。

---

## 五、工程化决策记录

### 5.1 Zod 精确锁定 `3.24.1`

不加 `^` 前缀，锁死版本。触发原因是一个具体问题：

`zod@3.25.x` 的 `exports["."].types` 指向 `./index.d.cts`（CommonJS 类型声明），
而包根的 `index.d.ts` 只是一个 105 字节的转发 stub。
在某些模块解析配置下，这会导致 `import { z } from 'zod'` **类型解析失败**，
进而让所有回调参数退化为 `any`，产生 5 条连带的「隐式 any」误报。

锁定 `3.24.1`（经典布局，`types: ./index.d.ts`）后，在 node10 / node16 / nodenext /
bundler 四种解析模式下均干净。**这不是为绕过工具报错，而是消除一整类解析歧义。**

### 5.2 显式标注 `.refine` 回调参数类型

```ts
.refine((value: string) => value.endsWith('.edu.cn'), { ... })
```

标注 `: string` 在正常情况下多余，但能让代码在**任何工具配置**下都成立，
不依赖工具是否正确解析了 zod 的类型。成本为零，收益是消除一类环境相关的误报。

### 5.3 端口选择

本机 **5173 / 5174 / 5175 已被其它 Vite 实例占用**，8000/8001/8010 亦被占用。
因此：

| 服务 | 端口 | 说明 |
| --- | --- | --- |
| 后端 API | **3080** | 避开 3000/8000 系列 |
| 前端 dev | **5180** | 避开 5173-5175 |
| 前端 preview | **5181** | dev + 1，`strictPort` 保证不静默漂移 |

三者均可用环境变量 `PORT` 覆盖。Vite 开启 `strictPort: true`，
端口被占用时**直接报错退出**，而不是悄悄换到 5181 导致联调时找错地址。

### 5.4 开发期同源代理

Vite 把 `/api` 代理到 `http://127.0.0.1:3080`，使前端开发期与生产环境**同源**：

- 前端代码里**没有任何硬编码的 API 地址**
- 不需要携带凭据的 CORS 预检
- Cookie 行为与生产一致

### 5.5 构建产物必须验证（一个真实 bug 的记录）

本次开发中，**`schema.sql` 在开发模式下始终正常，在编译产物下却启动失败**：

- `tsx` 直跑 `src/db/index.ts` → 读到 `src/db/schema.sql` ✓
- `node dist/index.js` → 读 `dist/db/schema.sql` ✗ **不存在**

根因：`tsc` 只编译 `.ts` 文件，**不会把 `schema.sql` 这类资源带进 `dist/`**。
原有的两个候选回退路径在 dist 下恰好都指向同一个不存在的文件，因此完全没兜住。

修复：
1. `apps/server/scripts/copy-assets.mjs` 在构建后复制非 TS 资源（仅用 `node:fs`，零新依赖）
2. `apps/server` 的 `build` 脚本串上该步骤：`tsc && node scripts/copy-assets.mjs`
3. `readSchema()` 的报错改为**列出所有尝试过的路径**，并提示构建步骤

**教训**：开发模式跑通不等于构建可用。端到端测试必须**同时覆盖 `tsx` 直跑与 `node dist/` 运行**两条路径，
否则这类「只影响产物」的缺陷会一路带到部署环节。

---

## 六、生产化演进路线

当前实现聚焦「可跑通、可验证、架构不挡路」，以下为明确的下一步：

### 6.1 数据库 → PostgreSQL

**触发条件**：需要多副本部署，或单表超过约 1000 万行。
**改动范围**：`db/index.ts` + `auth.repository.ts` 两个文件。
**原因**：所有 SQL 已被收敛在这两处，service / routes 层不含任何 SQL。

### 6.2 验证码 → 真实邮件 / 短信网关

当前 `EXPOSE_VERIFICATION_CODE=true` 会把验证码打到控制台。
`env.ts` 已强制：生产环境下该项**恒为 false**。
接入时替换 `auth.service.ts` 中标注 `TODO(生产化)` 的那一行即可。

### 6.3 限流 → Redis

**触发条件**：多副本部署。
当前内存 Map 在单进程内有效，多副本时各限各的。
接口已抽象为 `rateLimit({ max, windowMs, bucket, factor })`，替换存储层不影响调用方。

### 6.4 其他

- 图形验证码 / 行为验证（应对自动化撞库）
- 邮箱验证流程（当前 `email_verified` 字段已预留）
- 审计日志外发到集中式日志平台（当前 `auth_events` 表已记录）
- refresh token 绝对过期上限（长期持有则需定期强制重新认证）

---

## 七、验证情况

| 项目 | 结果 |
| --- | --- |
| TypeScript 严格模式类型检查 | 四个项目全部 **exit 0** |
| `vite build` | **exit 0**，81 模块 / 2.02s |
| 端到端（`tsx` 开发模式） | **27 / 27 通过** |
| 端到端（`node dist/` 编译产物） | **27 / 27 通过** |
| 页面渲染（真实 headless Chrome） | **4 / 4 通过** |
| shared 契约实证 | 全部通过（`scripts/verify-shared.ts`） |
| 端口 | 3080 / 5180 正常服务，5181 空闲未占用 |

> 编译产物这条路径是**后补的**，因为 §5.5 记录的 bug 正是它暴露出来的。
> 两条路径都通过后，`npm start` 才算真正可用。

端到端覆盖的 28 项包括：注册、重复注册冲突、弱密码拒绝、gmail/qq/163 等任意邮箱接受、
学号与邮箱双标识登录、错误密码、不存在账号（验证不泄露账号是否存在）、
令牌缺失与伪造拒绝、刷新令牌轮换、发码、冷却限流、错误验证码、重置成功、
验证码不可复用、改密后旧密码失效、改密后旧 refresh token 被吊销、登出、
统一 404 包络、非法 JSON 返回 400。
