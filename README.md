# ORULINK 校园智能伙伴

当前工程包含 React Web、Express 业务后端、Python 本机连接服务与官方受管理机器人应用。

**2026-10-01 状态：认证前后端、登录后工作台、左侧栏和顶部栏已接入；新 UI 资源与硬件基础项目已创建。工作台业务数据、其余业务页和硬件桥接待开发。**

先看 [当前工程与开发顺序](docs/CURRENT_STATUS.md)，再看 [运行手册](RUN.md)。当前说明以实际代码和创建记录为准。

## 本次工程整理

- `apps/web/src/app`：统一路由、认证守卫、公共布局、导航配置、说明页和 404。
- `apps/web/src/app/AppShell.tsx`：已接入登录后布局、11 项导航和移动抽屉；认证守卫已实现。
- `apps/web/src/features/dashboard`：已接入工作台横幅、六个内容区域及快捷入口。
- `apps/web/src/features/auth`：认证页面、认证 API 和上下文。
- `apps/web/src/lib/http.ts`：公共请求、错误与会话令牌处理。
- `UI/access`：正式素材源包；同步到 `apps/web/public/orulink`，三个认证页已使用新校园背景和机器人。
- `apps/robot-app`：本机 watcherobot 0.1.10 官方 CLI 实际生成，ID 为 `local.orulink.robot`。
- `apps/robot-connector`：已创建 FastAPI 服务基础，当前状态明确为尚未接入硬件。

## Web 快速开始

要求 Node.js ≥22.5；本机当前 Node 24.19.0、npm 11.17.0。数据库使用内置 node:sqlite。

在 `D:\desktop\ORULINK` 的 PowerShell 中：

```powershell
npm install
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
npm run dev
```

开发前自动同步 `UI/access` 资源；无需 Python 或 Pillow。前端默认 http://127.0.0.1:5180，后端默认 http://127.0.0.1:3080。端口可配置，当前占用情况以启动结果为准。

现有页面：`/login`、`/register`、`/reset-password`、`/app` 工作台和 404。`/` 根据会话跳转；登录后进入工作台。其余一级业务路由已有公共布局与开发中说明页。

`npm run seed` 可写入开发账号；现有种子账号为 `20240012` / `orulink2026`。本次没有执行种子或修改数据库。

## 工程职责

| 目录 | 放什么 |
| --- | --- |
| `apps/web` | 页面、交互、业务状态、静态公开资源 |
| `apps/server` | 认证、业务规则、SQLite、后续设备授权/指令/私有媒体 |
| `apps/robot-connector` | 本机 Runtime 状态、配对协调、应用监督、指令桥接；当前只有服务基础 |
| `apps/robot-app` | 官方 ApplicationContext 入口、后续白名单硬件执行模块；当前保留生成示例 |
| `packages/shared` | 前后端 TS 类型与 Zod 契约 |
| `UI/access` | 新资源源包、manifest、预览和设计参考 |
| `UI/background` | 旧素材原件，保留作历史参考 |
| `scripts` | 资源同步与现有开发工具 |
| `docs` | 当前状态、API、详细设计 |

Python 项目不属于 npm workspace；自己的项目代码不放进 Conda/site-packages。媒体和凭证不放 Web public 目录。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | Web + 业务后端；不会启动机器人项目 |
| `npm run dev:web` / `npm run dev:server` | 单独启动 |
| `npm run assets` | 校验并同步 11 张新资源，生成类型化引用 |
| `npm run assets:legacy` | 旧素材处理工具；不再是当前 Web 的前置步骤 |
| `npm run typecheck` | shared/server/web/scripts 类型检查 |
| `npm run build` | 编译 shared/server，构建 Web，并自动同步新素材 |
| `npm test` / `npm run test:coverage` | 独立内存库的认证测试 / 覆盖率报告 |
| `npm run test:e2e:isolated` | 自动启动随机端口与内存库的 HTTP 回归测试 |
| `npm start` | 启动已编译的业务后端 |

认证审查后已补齐 service / repository / DB 测试，验证结果与隔离规则见 [TESTING.md](docs/TESTING.md)。测试不依赖 `.env`，不接触开发数据库、不启动机器人。`robot-app` 目录当前权限被系统拒绝，管理员恢复步骤也在该文档中；不要删除或重建。连接服务启动方法见 [RUN.md](RUN.md) 和其项目 README。

## 今天及下一步

登录后 AppShell、工作台 UI 和认证跳转已完成第一阶段接入。接下来做待办/日历的真实数据闭环和剩余 P0 修复，同时接 Runtime 只读状态、worker 握手和设备授权，然后完成 happy 与单张照片的最小联调。其余校园模块和 AI 按里程碑扩展。

## 文档

- [当前工程、资源与开发顺序](docs/CURRENT_STATUS.md)：当前主入口。
- [登录后 UI 查看与接入说明](docs/UI_SHELL_IMPLEMENTATION.md)：Luna 识图结果、实际页面/交互和路由。
- [运行手册](RUN.md)：命令、目录、服务边界。
- [SDK 兼容性登记](docs/SDK_COMPATIBILITY.md)：环境、实际 manifest、Runtime/真机待补证据。
- [API 文档](docs/API.md)：现有认证 API。
- [认证测试与权限恢复](docs/TESTING.md)：测试隔离、覆盖范围、当前验证结果与管理员权限修复工具。
- [UI 页面说明](UI/README.md)：14 张页面截图。
- [新资源包说明](UI/access/README.txt)：11 张正式图和 3 张 Master 参考。
- [新资源预览指南](UI/access/ORULINK-assets-guide.html)：逐页复用与裁切规则。
- [硬件环境与创建方案](docs/HARDWARE_DEVELOPMENT_PLAN.md)、[机器人和页面设计](docs/ENGINEERING_DESIGN.md)、[联调详细方案](docs/WEB_HARDWARE_INTEGRATION.md)：前一阶段详细设计，结合当前状态使用。
- [技术栈说明](docs/TECH_STACK.md)、[历史项目总览](docs/PROJECT_OVERVIEW.md)：背景和历史分析。

前一阶段的方案 PDF 位于 `output/pdf/`，尚未更新本次实施记录。
