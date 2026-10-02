# ORULINK 运行与开发入口

更新：2026-10-01。当前完成度和目录职责见 [CURRENT_STATUS.md](docs/CURRENT_STATUS.md)。本次实际执行了项目创建、资源同步、类型检查、构建与 Python 语法编译；下方服务启动、测试和真机命令是使用说明，不表示本次全部执行过。

## 1. 本机环境与工程目录

| 项目 | 路径 / 当前基线 |
| --- | --- |
| 工程根目录 | `D:\desktop\ORULINK` |
| Web / 业务后端 | `apps/web` / `apps/server` |
| SDK 受管理应用 | `apps/robot-app`，已创建，ID local.orulink.robot |
| Python 连接服务 | `apps/robot-connector`，已创建基础代码 |
| Node / npm | 当前终端 24.19.0 / 11.17.0；Node 要求 ≥22.5 |
| 硬件 Python | `C:\Users\win11\anaconda3\envs\watcherobot\python.exe`，3.11.16 |
| SDK CLI | `C:\Users\win11\anaconda3\envs\watcherobot\Scripts\watcherobot.exe`，0.1.10 |
| SDK 应用 manifest | schema 2，应用版本 0.1.0，SDK >=0.1.10,<0.2，Windows |

Node 管理 Web/后端；现有 Conda 环境用于两个 Python 工程。不要把代码复制进 Conda 安装目录。Web 素材同步已改用 Node，不需要调用系统 Python。

## 2. Web 首次准备

在根目录 PowerShell 中：

```powershell
Set-Location -LiteralPath 'D:\desktop\ORULINK'
npm install
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
npm run assets
```

已有 `.env` 保留。根据自己的本机配置填写所需项，勿把凭证写进 UI 或 VITE 公开变量。

`npm run assets` 校验并复制 `UI/access/campus`、`UI/access/robot` 中的 11 张正式 WebP，生成：

- `apps/web/public/orulink/campus/`、`robot/`。
- `apps/web/src/lib/assets.ts`。

资源保持原生尺寸与透明背景。`UI/access/design` 的 Master 参考不发布。后续 `dev:web`、Web 构建和类型检查也会先自动同步。

不要手改生成文件；更新源包和 manifest 后重新同步。`assets:legacy` 保留旧素材处理工具，当前 Web 不依赖旧 `src/assets` 或 PNG 回退。

## 3. Web 日常启动

根目录执行：

```powershell
npm run dev
```

或分别执行：

```powershell
npm run dev:server
npm run dev:web
```

| 服务 | 默认地址 | 用途 |
| --- | --- | --- |
| Web 开发 | http://127.0.0.1:5180 | 认证页面；后续业务页 |
| Express | http://127.0.0.1:3080 | 认证 API 和数据库 |
| Web 预览 | http://127.0.0.1:5181 | 构建后预览 |
| connector | http://127.0.0.1:8769 | 单独启动；目前未接通 Runtime |

这些是配置默认值，没有重新探测当前端口占用。`npm run dev` 只启动 Web 和业务后端，不自动运行设备或 SDK 示例。

当前入口 `/login`、`/register`、`/reset-password` 和工作台 `/app`。根路径 `/` 按会话跳转，登录成功后进入工作台。直接访问 `/app/*` 需要登录；其余业务入口目前是带公共布局的开发中说明页。

开发账号由 `npm run seed` 写入。种子包含 `20240012` 和 `20240013`，密码均为 `orulink2026`；只能用于开发。本次没有执行种子。

## 4. 连接服务开发启动

在独立 PowerShell 中：

```powershell
Set-Location -LiteralPath 'D:\desktop\ORULINK\apps\robot-connector'
$env:PYTHONPATH = Join-Path (Get-Location) 'src'
& 'C:\Users\win11\anaconda3\envs\watcherobot\python.exe' -m orulink_connector
```

本机 FastAPI/Uvicorn 依赖已存在，当前无需再次安装。配置从进程环境读取；`.env.example` 是说明模板，程序不会自动加载 `.env`。

| 配置 | 默认 / 规则 |
| --- | --- |
| ORULINK_CONNECTOR_HOST | 127.0.0.1，仅允许回环地址 |
| ORULINK_CONNECTOR_PORT | 8769，有效端口范围 |
| ORULINK_CONNECTOR_TOKEN | 未配置；私有接口启用需独立且至少 32 字符的凭证 |

凭证只供业务后端与连接服务使用，不放前端配置。`/health` 仅返回自身健康；`/internal/status` 需要 Bearer 凭证，未配置返回 503，不匹配返回 401。

目前返回 scaffold、Runtime not_checked、application not_connected、robot unknown；服务没有 SDK 发现、配对、应用启动或指令功能。不要把健康接口成功当成真机在线。

本次未启动连接服务。结束开发后在该终端 Ctrl+C；PYTHONPATH 是该终端的临时配置，避免继续用它启动无关 Python 工程。

## 5. 官方机器人应用怎样继续

`apps/robot-app` 已实际初始化，勿在已有目录重复 app init。创建记录和后续执行层设计见 [应用开发说明](apps/robot-app/docs/DEVELOPMENT.md)。

当前 `app.py` 是官方 hello/happy 示例。通过 Runtime 受管理启动时，若支持 behavior，会播放一次 happy。不要直接 `python app.py`，也不要把官方 README 中的 setup/run/publish 全部当作创建步骤自动执行。

后续先获取当前 Runtime/设备状态并登记兼容性，再实现 worker 通道、授权和白名单；确定实际设备后再进行受管理启动与真机动作。本次未执行 app run、robot setup、配对、发布或固件操作。

## 6. 编译与现有检查工具

根目录：

```powershell
npm run typecheck
npm run build
```

构建顺序 shared → server → web；server 构建复制 schema.sql，Web 构建同步新资源。构建后可执行：

```powershell
npm start
npm run preview -w @orulink/web
```

`npm start` 启动业务后端，不启动机器人。预览仍需后端 API；生产部署另行配置同源 API、HTTPS、Cookie 和静态缓存。

认证审查后已补齐 service / repository / 数据访问层测试。细节、当前验证结果和隔离规则见 [TESTING.md](docs/TESTING.md)。原有 `test:e2e` 与 `test:render` 仍保留，分别需要已有后端和前端服务。

### 6.1 推荐：无需服务的隔离测试

```powershell
npm test
npm run test:coverage
npm run test:e2e:isolated
npm run test:contract
```

`npm test` 与 coverage 每个用例使用独立内存 SQLite，不读 `.env`。隔离 E2E 自动监听随机回环端口，测试结束后释放内存库与服务；不修改开发限流、不碰开发数据，不启动机器人。

### 6.2 对已有服务运行 E2E

`npm run test:e2e`（`scripts/e2e-auth.ts`）保留手工联调方式。全流程请求会超过默认的通用限流，且包含故意触发登录限流的用例；被测后端需开大通用配额，否则会报 429：

```dotenv
RATE_LIMIT_MAX=100000
RATE_LIMIT_AUTH_MAX=10      # 登录专用配额；e2e 会按此值推导探测次数
```

登录 / 发码等专用限流有独立分桶，不受影响。调高 `RATE_LIMIT_MAX` 仅用于本机测试，生产环境应保留较小值。

## 7. 常见问题

### robot-app 目录拒绝访问

当前普通终端无法读取或修改其 ACL，不能据此认为目录是空的。不要删除、重建或重复 `app init`。先查看 [权限恢复说明](docs/TESTING.md#2-robot-app-权限问题)，使用 `scripts/repair-robot-app-permissions.ps1 -WhatIf -Repair -TakeOwnership` 预演，实际修复必须在管理员 PowerShell 中执行。工具只修复该目录，不递归改子项或运行硬件示例。

### 素材同步失败 / 图片 404

确认 `UI/access/asset-manifest.json` 和 11 张正式图完整；执行 `npm run assets`。清单的字节数或哈希不符时会拒绝同步，需确认资源更新同时带了对应清单。发布 Web 时部署完整 dist，包括 orulink 资源目录。

### 启动报环境变量缺失

按第 2 节创建根目录 `.env`，不要覆盖已有配置。后端会按其环境加载规则读取配置；修改后手动重启服务。

### 端口占用

Vite 使用 strictPort，被占用会退出。后端 PORT 在后端环境中设置，Web PORT 是启动 Vite 时的进程环境；避免用根 dev 的单一 PORT 同时修改两端。若修改 API 端口，同步开发代理目标或反向代理配置。

### 忘记密码无法收到验证码

真实邮件/短信渠道尚未接入。开发模式按后端配置可能在响应/终端提供开发验证码；生产模式关闭此能力，必须接入真实下发。重发冷却值来自后端配置，默认 60 秒。

### 登录后怎样进入工作台

成功登录、注册或重置密码后自动进入 `/app`；已登录访问 `/login` 也会跳入应用。如果无法进入，先确认业务后端可达和会话恢复请求成功。页面功能范围见 [UI 接入说明](docs/UI_SHELL_IMPLEMENTATION.md)；工作台业务数据仍待接入。

### 想重置数据库

现有 `db:reset` 会清账号、令牌、验证码与认证审计，并写种子。脚本目前打印确认提示但不会真正等待确认；在补齐保护前不要把它当作普通启动或迁移步骤。本次没有执行。已有数据升级采用后续顺序迁移和备份，不直接删库。

## 8. 下一步开发入口

先按 [CURRENT_STATUS.md](docs/CURRENT_STATUS.md) 的交付包实施：登录后布局和 P0 → 业务/设备契约与 Runtime 状态 → 待办/日历和最小设备动作 → 提醒/音频 → 其余业务和 AI。完整模块与页面设计继续参考工程方案，实际完成度以当前说明为准。
