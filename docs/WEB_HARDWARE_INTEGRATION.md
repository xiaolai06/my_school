# ORULINK Web 与硬件联调、项目优化实施说明

> 阶段说明：本文保留详细集成设计与创建前的静态分析。后续实际创建、目录变更、新资源接入和编译结果见 [CURRENT_STATUS.md](CURRENT_STATUS.md)。本文中的未来接口/状态不代表已经实现。

版本：v1.0 | 编制日期：2026-10-01 | 对象：当前 `D:\desktop\ORULINK` 工程

## 1. 结论与适用范围

**现有项目可以继续开发。推荐保留 React + TypeScript 前端、Express + TypeScript 业务后端、SQLite 数据库，在现有工程中增加 Python 设备连接服务和受官方 Runtime 管理的机器人应用。**

当前代码是认证子系统，尚不是完整的校园智能伙伴，也没有形成 Web 控制硬件的调用链。现有目录分层、共享校验、认证服务和视觉素材有复用价值。下一步应先补业务入口、设备状态与授权，再实现一个可追踪的机器人动作和拍照闭环，然后接入任务、提醒与 AI。

两份指南总体可用，需要结合当前代码调整：实施指南中“业务后端使用 FastAPI”属于选型建议；本项目已实现 Express 认证，不必为接 SDK 整体重写。真正需要 Python 的是 SDK 执行层，Python 连接服务可用 FastAPI，业务数据仍由 Express 统一管理。

### 1.1 本说明的证据边界

| 标记 | 含义 | 本次涉及内容 |
| --- | --- | --- |
| 当前源码事实 | 本次直接读取工程文件所得 | 路由、认证、表结构、脚本、现有目录 |
| 指南记录 | 用户上传 PDF 的说明或历史基线 | 曾配对成功、happy 示例、建议环境与开发步骤 |
| 官方当前参考 | 2026-10-01 查阅官方仓库 main 所得 | Runtime 接口、受管理应用、媒体 API 与限制 |
| 建议设计 | 为 ORULINK 提出的实现方案 | 目录、项目接口、授权模型、阶段与验收标准 |
| 已确认的环境 | Conda 与安装元数据只读核对 | watcherobot 环境、Python 3.11.16、SDK 0.1.10、常规依赖范围 |
| 待验证 | 需要运行实例或设备证据 | Runtime/应用实际版本、固件、网络、摄像头与音频表现 |

本次完成文档和源码静态分析，未运行项目测试、安装 SDK、配对设备、发送硬件指令或读取真实账号数据。构建产物和测试脚本存在，不等于本次确认构建或测试通过。官方 main 的方法也不等于本机安装版本已经支持。

实施指南记载的“此前配对成功、my_app 正常运行”可作为历史线索。当前终端 PATH 未找到 `watcherobot` 或 `conda`，但通过绝对路径已确认 Anaconda 与 watcherobot 环境：Python 3.11.16、SDK 0.1.10。指南的 `C:\Users\win11\my_app` 本轮不存在，历史应用路径仍待定位。环境详情见 `HARDWARE_DEVELOPMENT_PLAN.md`，不能将 PATH 结果当成未安装。

## 2. 现在的内容与代码分别有什么

### 2.1 工程现状

| 位置 | 已有内容 | 当前作用与缺口 |
| --- | --- | --- |
| `apps/web` | React、Vite、TypeScript；登录、注册、找回密码、404；认证上下文、API 客户端、表单组件和样式 | 可作为 Web 基础；没有业务主框架、工作台、设备页面和受保护业务路由 |
| `apps/server` | Express；认证路由、service、repository；密码哈希、JWT、限流、错误处理、SQLite | 可复用账号与业务服务分层；没有设备、课程、任务、提醒等模块 |
| `packages/shared` | API 类型、错误定义、Zod 输入校验 | 前后端共享契约；尚未定义设备、授权、异步操作和指令契约 |
| `scripts` | 素材处理、共享契约检查、接口检查、浏览器渲染检查、数据库重置 | 有开发辅助基础；重置脚本需要先完善保护措施 |
| `UI` | 14 张页面设计截图，背景和机器人素材 | 已有产品视觉规划；截图不代表相应业务已实现 |
| `docs` | 技术选型、认证接口、项目总览、功能与 UI PDF | 已有说明基础；硬件集成以本说明为后续实施入口 |
| 本地数据与构建产物 | SQLite 文件及 WAL/SHM、部分 dist 产物 | 存在开发数据和历史构建；未检查其中真实记录、未确认其与当前源码一致 |

现有数据库只有 `users`、`verification_codes`、`refresh_tokens`、`auth_events` 四类表。当前邮箱字段是 `email`，接受合法普通邮箱，并非只允许校园邮箱。此前说明中的旧字段或旧限制应以本次源码为准。

当前工作目录未发现 Git 仓库，建议在开始业务和硬件扩展前建立版本管理，排除 `.env`、数据库、媒体、日志和生成产物。该步骤尚未执行。

### 2.2 已有认证接口

当前接口前缀是 `/api/auth`，包括 health、register、login、refresh、logout、forgot-password/code、reset-password、me。可复用密码 scrypt 哈希、access/refresh 分离、refresh 轮换、共享参数校验和审计记录。

但“账号可以登录”不能代表“该账号可以控制某台机器人”。硬件接口需要独立的权限检查、设备授权和操作审计。

### 2.3 当前还没有实现的产品范围

工作台、课程、待办、日历、社团、资料、校园信息、账本、日记、AI、设备共 11 个业务模块仍属于规划/设计范围。当前入口 `apps/web/src/main.tsx` 将 `/` 指向登录页；登录、注册、改密成功后回到 `/`，还没有真正进入工作台。

## 3. 开始硬件联调前，先优化哪些代码

以下是改进清单，本次没有修改应用实现。

| 优先级 | 发现与源码位置 | 建议修改 | 完成标准 |
| --- | --- | --- | --- |
| P0 | `main.tsx` 只有认证路由，登录成功回到登录入口 | 增加 `/app` 主布局、`/app/dashboard`、`/app/devices`、受保护路由；认证初始化期间显示加载状态 | 刷新与登录后进入真实页面；未登录访问业务页被拦截 |
| P0 | `auth.routes.ts` 刷新读取 `orulink_remember`，当前代码未写入该偏好 | 将持久会话偏好存入服务器会话记录，轮换时继承；统一登录、注册、改密规则 | 勾选“记住我”后刷新仍保留持久 Cookie 语义；未勾选保持会话 Cookie |
| P0 | `auth.service.ts` 验证码冷却按输入 identifier 查询，但按 student_no 写入 | 冷却与存储统一按用户 ID + purpose，或统一规范化后的学生号；学号/邮箱视为同一账号 | 切换学号与邮箱不能绕过同一账号的重发冷却 |
| P0 | `reset-db.ts` 不带 --yes 时只打印警告，随后直接清表 | 未明确确认时退出；生产环境拒绝；备份、事务、专用开发数据库；结构升级改用版本迁移 | 误运行不会删除真实数据；新增表或列不依赖清库 |
| P0 | `/me` 校验令牌和用户存在，没有复用 active 状态检查 | 提取统一认证中间件；所有业务/设备请求检查用户状态与权限 | disabled/pending 用户无法发送硬件指令 |
| P0 | `generalRateLimit` 默认同 IP 60 次/分钟；`app.ts` 全局挂载 | 状态读取与控制写入分配不同额度；按用户与连接服务分桶；缓存 Runtime 快照、必要时用 SSE | 2 秒轮询每页约 30 次/分钟，两页及其他操作不会互相误伤 |
| P1 | `rateLimit.ts` 优先相信原始 X-Forwarded-For | 根据实际代理链配置 trust proxy，统一使用可信 req.ip；本地直连不接受伪造代理头 | 直接请求不能通过自填头部绕过限流 |
| P1 | 找回密码为未知账号返回 IDENTITY_NOT_FOUND | 对外统一提示，内部保留审计；在已验证渠道发送验证码 | 不通过找回接口泄露账号存在性 |
| P1 | 邮件/短信发送仍是 TODO；CAS 按钮为占位 | 对接真实发送渠道；学校认证取得实际协议、回调地址与授权后实施 | 生产找回密码可完成；占位按钮明确说明或隐藏 |
| P1 | schema.sql 使用 CREATE IF NOT EXISTS | 加 schema_migrations 与顺序 SQL 迁移，先备份、兼容旧字段、失败回滚 | 旧数据库可升级；保留账号和未来授权记录 |
| P1 | `api.ts` 仅 GET/POST，缺少默认超时和响应运行时校验 | 扩展方法、AbortSignal、契约校验；查询重试与控制指令重试分开；控制 POST 携带幂等键 | 请求取消不变成错误成功；超时指令不会被盲目重发 |
| P1 | 初始 authApi.refresh 与内部共享刷新 Promise 不统一 | 统一会话恢复入口；验证 StrictMode、多标签页与 refresh 轮换并发 | 并发恢复不会互相使令牌失效；本项为待验证风险 |
| P2 | `useAsyncSubmit.ts` 存活标记缺卸载清理，缺即时提交锁 | 补卸载清理与 ref 锁；设备状态轮询在卸载、退出登录、切换授权时取消 | 重复点击、离页后的请求收尾清晰 |

P0 在设备写操作前完成。P1 与首次闭环同步处理。当前单机开发可以继续使用 SQLite；以后迁移 PostgreSQL 要同时处理迁移、SQL 方言、日期、约束、并发、备份恢复，不能只改数据库连接字符串。

## 4. SDK、Runtime、机器人应用分别负责什么

### 4.1 名称与边界

| 名称 | 负责什么 | 不应承担什么 |
| --- | --- | --- |
| WatcheRobot Python SDK | 在 Python 应用中调用机器人能力，读取设备信息、能力、执行结果 | 不提供本项目课程/待办数据，也不自动生成完整校园 AI 服务 |
| 官方 Runtime / Daemon | 配对、设备连接、应用启动管理、设备通道及状态 | 不等于 ORULINK 用户权限或业务数据库 |
| `robot-app` | 被 Runtime 启动，获得 ApplicationContext，通过 app.robot 执行白名单能力 | 不再单独建立另一条机器人原始连接，不承载整个业务后端 |
| `robot-connector` | 本项目新增的本地连接服务：读取 Runtime 状态、提交配对、管理应用、转发指令、汇总操作状态 | 不重复实现账号系统、校园数据或设备底层协议 |
| Express 后端 | 登录、业务数据、DeviceGrant、权限、指令记录、提醒、AI 工具服务 | 不直接在 Node 中冒充 Python SDK，也不把 Runtime 全接口直接公开 |
| React Web | 展示状态、配对向导、授权提示、控制动作和结果 | 不持有 SDK 控制凭证、模型密钥，不直接启动 Python 或终端命令 |

上传 SDK 指南第 1-7 页介绍安装、创建应用、受管理启动和 happy 示例，第 8 页是能力概览。Python 3.10-3.12 是参考范围，首期建议独立 Python 3.11 环境。文档示例的 SDK 版本范围是 manifest 约束，不是本机实际版本，也不能当作已验收版本锁定。

当前官方文档要求使用受管理的 Application 上下文；SDK 提供原子硬件能力，校园 Agent、ASR 和 TTS 需要我们另外接入。见 [官方 SDK 说明](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/README.md)。

### 4.2 如何启动与开发

应用应由 `watcherobot app init` 创建基础结构，再按实际 SDK 生成的 `app.json` 扩展；由 `watcherobot app run <应用目录>` 管理启动。不能把普通 `python app.py` 的成功或离线 Hello 的退出码当作设备动作已完成。

业务逻辑运行在电脑端的 Web 服务和 Python 应用中。首期无需把 React、Express 或整套 Python 项目烧录进机器人。设备固件是否要升级，由 SDK/固件兼容性核对和官方发布要求决定。

优先保留能运行官方示例的原环境作为基线；确认环境真实存在后再克隆开发环境。当前不能直接照文档执行某个假定的 conda 环境名称、路径或安装命令。

## 5. 推荐的整体架构

```mermaid
flowchart TD
    W[React Web] --> B[Express 业务后端]
    B --> DB[(SQLite 业务与授权数据)]
    B --> C[Python robot-connector]
    C -->|管理 REST：状态与配对| R[官方 Runtime]
    C <-->|私有 worker 通道| A[受管理 robot-app]
    A -->|app.robot / Python SDK| R
    R <-->|官方设备通道| H[机器人]
    J[持久化提醒执行进程] --> B
```

首期所有服务在同一台 Windows 电脑运行，机器人处于可互通的局域网。Web 只访问自己的业务后端；Express 通过 RobotClient 调用连接服务。

将 connector 与 robot-app 分开，是为了应用退出后仍能显示状态、配对和启动应用。这是本项目的工程选择。官方 `sdk_media_lab` 也展示了把本机 Web 服务放进受管理 Python 应用的可行方式，但它是示例中的自建桥接服务，不是通用浏览器 SDK。见 [官方桥接示例](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/examples/sdk_media_lab/app.py)。

### 5.1 技术栈保留与新增

| 层 | 决策 | 原因 |
| --- | --- | --- |
| Web | 保留 React + TypeScript + Vite | 已有认证、组件、样式与素材，直接扩展业务路由 |
| 业务后端 | 保留 Express + TypeScript | 统一复用认证和业务服务；接 Python 服务无需重写后端 |
| 数据库 | 首期保留 SQLite，补版本迁移 | 单机验证足够；一个业务后端拥有数据库写入职责 |
| 连接服务 | 新增 Python 3.11 + FastAPI，异步 HTTP 客户端和私有 worker 通道 | 接官方 Python 生态，独立提供控制平面 |
| 硬件应用 | 官方 Python SDK + ApplicationContext | 按官方生命周期获取设备通道 |
| 契约 | TS/Zod 对外接口；connector OpenAPI；worker 版本化 JSON Schema | 明确边界，减少 TS/Python 手工复制字段造成的不一致 |
| 提醒 | 一个独立常驻执行进程，SQLite 持久化任务与租约 | 不依赖页面定时器，避免重复进程重复执行 |
| AI | 业务后端中的模块，后续接所选模型/语音服务 | 首期没有必要新增复杂微服务 |

不需要让 SQLAlchemy/Alembic 与 Node 同时管理同一数据库。当前数据库迁移由 TS 后端统一负责。若未来确有团队或部署原因改用 Python 业务后端，应单独规划认证、接口、数据迁移和切换验收。

### 5.2 端口与通信

| 通道 | 参考值 | 用途与约束 |
| --- | --- | --- |
| Web 开发 | 5180 | 本项目已有 Vite 端口 |
| Express | 3080 | 本项目已有 API 端口，按环境配置 |
| connector | 8769 | 本说明建议值，尚未创建；监听 127.0.0.1，冲突可配置 |
| Runtime 管理 | 127.0.0.1:8767 | 官方默认值；优先发现真实 control_url，验证为可信本机地址 |
| 机器人通道 | 8765 | 官方 Runtime 设备通道参考值，不供 Web 直接连接 |
| Application 业务 HTTP | 8766 | 官方默认应用端口参考；不等于 Runtime 管理 REST |
| connector 与 worker | 本机私有动态通道 | 独立凭证、握手、心跳；不暴露给浏览器 |

上述官方端口与单连接槽位参考 [Runtime 协议说明](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/contracts/runtime-profile-index.md)。实际配置和安装版本优先。不得将未验证的任意 URL 作为后端转发目标。

## 6. 设备状态、配对和授权怎样实现

### 6.1 状态不能只存一个 online 布尔值

建议返回独立状态：connector 是否可达、Runtime 是否可达、受管理应用是否 ready、机器人连接阶段、当前用户授权、观测时间、能力快照与最近错误。

例如：机器人已经连接，但应用未运行时，应显示“设备已连接，控制应用未就绪”；用户没有授权时，应显示“设备已连接，当前账号尚未获授权”。任何状态请求失败都不能被误当成设备确定离线。

建议状态字段：`observedAt`、`stale`、`connector.state`、`runtime.state`、`application.state`、`robot.state`、`connectionEpoch`、`identityScope`、`hardwareDeviceId`、`grant.state`、`capabilities`、`lastError`。硬件 ID 未知时返回 null。

首期可 2 秒轮询、超过 6 秒未获得有效快照显示“状态待更新”；这两个值是项目建议，不是 SDK 时序保证。后台标签页退避，页面离开停止轮询；由 connector 统一采样，避免每个标签页重复读取 Runtime。与第 3 节限流改造一起实施。

### 6.2 官方管理接口与本项目接口要分清

以下为当前官方 Runtime 源码中的接口，不是现有 Express 已实现的接口：

| 方法与路径 | 作用 | 注意 |
| --- | --- | --- |
| GET `/daemon/status` | Runtime 状态 | 只获取允许展示的字段 |
| GET `/daemon/devices` | 当前设备连接槽状态 | 当前单槽语义，不是多台机器人资产列表 |
| POST `/daemon/devices/pair` | 提交 pairing_code 与 target_mode | `target_mode: python_sdk`；202 仅表示接受请求 |
| POST `/daemon/devices/pair/cancel` | 取消配对尝试 | 处理与完成同时发生的竞态 |
| POST `/daemon/devices/disconnect` | 断开当前设备 | 与撤销某个用户授权是不同操作 |
| GET `/daemon/logs?after_id=...` | 增量诊断日志 | 连接服务过滤敏感信息后提供排障摘要 |

当前 main 的配对请求还支持可选设备 IPv4；是否使用，应先确认本机版本。不要将它当作稳定硬件标识。接口依据 [官方管理 REST 源码](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/src/watcherobot/runtime/daemon/control/rest.py)。

### 6.3 配对向导的完整流程

1. Web 登录后读取项目后端的状态快照。缺 connector、缺 Runtime、缺应用、设备未连接分别说明处理步骤。
2. 用户确认机器人联网并打开实际固件提供的 Python SDK/配对入口，读取 6 位码。旧文档可能叫 Desktop Link，应按设备实际菜单操作。
3. 后端确认本地操作者资格、没有冲突中的配对、当前会话可操作，创建 PairingOperation。
4. connector 向 Runtime 提交配对码；码只短暂处理，不写普通日志或数据库，不交给 AI。
5. Web 显示“正在寻找/连接”，读取 operation 状态；不能收到 202 就显示成功。
6. 收到 Runtime 的有效 connected 状态后，记录此次连接实例，确认应用 ready；再创建当前用户的 DeviceGrant。
7. 只有设备连接、应用就绪、授权有效、状态新鲜、能力可用时，开放相应控制。
8. 配对失败保留明确原因，允许重新输入；取消后核对最终设备状态，防止已连接却错误显示“完全取消”。

若设备已连接，先显示当前连接状态并走本地可信授权流程，不能重复配对，也不能让任意新注册账号自动认领。首期建议只有本机管理员/被本机确认的操作者能创建首个 owner 授权。

### 6.4 配网、连接与平台绑定的区别

配网是让设备接入 Wi-Fi；配对是让 Runtime 与设备建立连接；平台绑定是允许某个 ORULINK 账号使用当前连接。已联网设备可以先走局域网配对，无需为了开发 Web 强行加入 BLE 配网。

平台授权写入失败时，应显示“设备已连接，账号授权未完成”，允许补做授权；不要擅自把已成功的物理连接断开。撤销授权不等于断开设备，更不等于恢复出厂或清 Wi-Fi。

同一 Wi-Fi 名称不保证设备互通，校园网可能隔离客户端或阻断广播。排障顺序为网络互通、实际控制地址、Runtime 日志、精确的防火墙规则；不以关闭全部防火墙作为常规方案。

### 6.5 没有稳定设备 ID 时怎么办

官方当前协议的 hello 不承诺稳定硬件 ID。因此平台自己生成的 UUID、IP、设备名称都不能冒充厂商硬件 ID。

首期建立 `connectorId + connectionEpoch` 的本地连接身份，标记 `identityScope=local_session`。新配对、设备替换或无法确认连续性的 Runtime 重启后，旧授权不得自动套到新设备；重新确认后授权。经过验证的同一会话短暂网络重连可保留连接身份，但不能只凭 IP 相同就判断是同一设备。

以后 SDK 提供稳定标识时再迁移，保留本地记录与真实硬件标识的来源。该规则依据协议限制制定，见 [Runtime 协议说明](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/contracts/runtime-profile-index.md)。

## 7. Web、后端、connector 的项目接口设计

以下全部是拟新增接口，现有代码尚未实现。为避免打断认证接口，认证仍保留 `/api/auth`，新业务接口可使用 `/api/v1`。

| 项目接口 | 作用 | 权限与返回 |
| --- | --- | --- |
| GET `/api/v1/devices/status` | 当前用户可见的设备状态 | 已登录；返回经过过滤的快照 |
| POST `/api/v1/devices/pairings` | 发起配对 | 本地可信操作者；幂等键；返回 operationId |
| GET `/api/v1/device-operations/{id}` | 读取配对/启动等操作状态 | 仅发起者或管理员可读 |
| POST `/api/v1/device-operations/{id}/cancel` | 请求取消操作 | 返回取消请求状态，并查询最终结果 |
| POST `/api/v1/devices/grants` | 为当前连接创建/确认授权 | 需要本地确认；用户身份取服务器会话 |
| DELETE `/api/v1/devices/grants/{id}` | 撤销授权 | owner/管理员；立即阻止新指令 |
| POST `/api/v1/devices/commands` | 提交白名单指令 | 有效授权与能力；返回 commandId |
| GET `/api/v1/device-commands/{id}` | 查询指令状态和结果 | 所属用户/授权范围 |
| POST `/api/v1/device-commands/{id}/cancel` | 请求停止当前指令 | 只对有验证停止语义的命令开放 |
| POST `/api/v1/devices/disconnect` | 断开物理设备 | 本机 owner/管理员；提示影响共享用户 |
| GET `/api/v1/device-media/{id}` | 下载/查看照片或录音 | 每次检查用户与文件权限；不可公开静态托管 |

connector 的接口仅供业务后端访问，例如 `/internal/status`、`/internal/pairings`、`/internal/app/start`、`/internal/commands`。这是自定义私有接口，不伪装成官方 Runtime 接口。发现设备列表、BLE 配网、实时视频均不纳入第一版必做范围。

### 7.1 契约与鉴权要求

外部请求只允许规定的命令类型和字段，不能上传任意 Python、脚本、路径、命令行或 Runtime URL。用户 ID、授权版本、连接实例从后端生成，不能相信 Web 请求中的自称身份。

推荐统一字段：`contractVersion`、`requestId`、`commandId`、`type`、`payload`、`connectionEpoch`、`grantId`、`grantRevision`、`expiresAt`。不同命令用独立 schema，限制文本长度、录音时长、动作次数、文件大小。

Web 到后端使用现有 access token 并补资源授权；Cookie 相关接口按实际部署补 Origin/CSRF 校验。后端到 connector 使用独立本地凭证；connector 到 worker 再使用独立握手凭证，避免任何本地网页都能调用设备。凭证只存后端/本机受限配置，不能放到 VITE 环境变量或浏览器存储。

鉴权必须发生在任何执行前。因为现有 API 客户端会在 TOKEN_EXPIRED 后重放请求，设备 POST 还需要保持同一个幂等键；不能将“认证后重试”变成重复硬件动作。

## 8. 硬件能力第一版具体做什么

### 8.1 能力范围与实施顺序

| 能力 | SDK 参考 | ORULINK 第一版用途 | 本项目验证状态 |
| --- | --- | --- | --- |
| 设备与能力快照 | app.robot.device_info / capabilities | 展示实际版本、能力、可用动作 | 待实际环境读取 |
| 内建行为 | behavior.play / Job.wait | 完成任务后的 happy 动作、连通性检查 | 指南有历史基线；本次未验证 |
| 单张照片 | camera.capture / ImageFrame.save | Web 拍照按钮、授权照片查看 | 待 JPEG 与页面显示验证 |
| 文件或 PCM 播放 | audio.play_file / play_pcm | 短音效、后续 TTS 播报 | 待固件与格式验证 |
| 定时 PCM 录音 | microphone.record_pcm | 半双工语音输入 | 待 WAV、长度、采样格式验证 |
| 停止与资源收尾 | job.cancel、behavior.stop、audio.stop 等 | 防止持续播放、释放资源 | 逐项验证设备确认语义 |
| 灯光、运动、动画等 | SDK 概览与实际能力 | 后续增强反馈 | 暂不全量开放，按资源占用与真机能力推进 |
| 实时视频、全双工音频、端侧视觉 | 当前示例与固件能力 | 后续专题功能 | 不属于首期承诺能力 |

Web 控件根据实际能力与验证结果启用。API 名称存在、supports 返回或文档列举都不能代替真机效果验收。涉及 camera.capture 的旧固件兼容场景，不能只因能力快照暂未填充就判定绝对不支持，应走明确的兼容诊断流程。

### 8.2 四项 SDK 能力的开发内容

本轮只说明调用合同与开发职责，不提供实现代码。同步 SDK 调用需移出异步事件循环，并在受 Runtime 管理的 ApplicationContext 中执行。

| 能力 | 接口与返回概念 | 要开发的配套内容 |
| --- | --- | --- |
| 行为 | behavior.play 返回 Job；Job.wait 等待完成 | 行为目录与参数校验、完成/失败/取消状态、停止路径、人工效果验证 |
| 拍照 | camera.capture 返回 ImageFrame，可保存 JPEG | 限时采集、JPEG 校验、私有原子落盘、媒体索引、保存失败说明 |
| PCM 录音 | microphone.record_pcm 返回 AudioRecording | 录音时长上限、WAV 保存、质量元数据、录制结束和资源收尾 |
| 播放 | audio.play_file/play_pcm 返回 AudioPlayback，可 wait/stop | 格式和能力核对、播放完成、停止确认、与录音互斥 |

参考 [行为示例](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/examples/hello_robot/app.py)、[Job 定义](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/src/watcherobot/job.py)、[拍照示例](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/examples/capture_photo/app.py)、[Robot API](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/src/watcherobot/robot.py)。

原始设备麦克风包是 Opus；open_pcm / record_pcm 才得到解码 PCM，默认 16 kHz、单声道、16 位 little-endian。不能把原始包直接改扩展名为 WAV。参考 [麦克风合同](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/microphone-audio.md)。

record_pcm 是同步定长录制，不能以取消网页请求表示立即停止；首版可明确等待本次短录制结束。需要即时停止时，再采用 SDK 流式会话并单独验证其退出方式。拍照当前没有已核实的 stop 接口，不设计虚假的“立即停止拍照”。

### 8.3 指令状态、超时与取消

平台指令建议状态：`queued`、`accepted`、`running`、`succeeded`、`failed`、`cancel_requested`、`cancelled`、`expired`、`unknown`。例如照片收到且文件有效才算 succeeded，行为 Job 完成才算 succeeded。

首期用一个 worker、有限队列、串行执行。每个 commandId 去重；相同幂等键但不同参数拒绝。执行前再次校验授权版本、连接实例和期限。worker 重启时，已完成结果可读取，原运行中任务标 unknown，不能自动重新播放。

停止命令走单独控制路径，不排在它要停止的长操作之后。取消异步任务或 `asyncio.to_thread` 的 await，不会自动停止线程或机器人；只有对应 SDK 的取消/停止确认才能记录 cancelled。停止未确认时，保留资源占用和“停止待确认”提示。

超时意味着规定时间内未取得明确结果，不保证动作没发生。例如拍照超时后，设备可能已接受拍摄。先查询状态或做明确收尾，不以网络失败为理由自动重发。参考 [官方媒体样例的超时与收尾说明](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/examples/sdk_media_lab/README.md)。

### 8.4 媒体保存与访问

拍照/录音按 commandId 生成受控文件名，限制类型、大小、数量、保留时间；保存到私有存储，不放 `apps/web/public` 或素材目录。后端以媒体 ID 查元数据并校验用户权限，再返回文件流。不要接受任意磁盘路径下载请求，也不要把大量二进制塞进状态 JSON。

默认不录制、不自动拍照；页面显示正在采集，用户可停止和删除。仅在明确功能需要时上传语音/图像到所选服务。保存文件与操作成功分别记录，磁盘满不能假装成功。

## 9. 建议新增的目录、模块与数据

### 9.1 目录蓝图

```text
ORULINK/
  apps/web/src/
    app/                     主布局、导航、受保护路由
    features/dashboard/      工作台
    features/devices/        状态、配对向导、授权、操作记录
    features/tasks/          第一批业务
  apps/server/src/
    middleware/auth.ts       统一认证与用户状态
    modules/devices/         routes / service / repository / policies
    integrations/robot/      RobotClient、connector 契约适配
    db/migrations/           数据库版本迁移
    jobs/                    提醒执行、租约、重启恢复
    storage/                 私有媒体与清理
  apps/robot-connector/       新 Python 项目
    pyproject.toml
    src/orulink_connector/   配置、Runtime 发现、状态、监督、操作、worker 通道
  apps/robot-app/             SDK 创建的受管理应用
    app.json                 由实际 app init 生成并确认
    app.py                   ApplicationContext 入口
    campus_robot/            dispatcher、能力适配、媒体与收尾
  packages/shared/src/       设备、指令、授权 schema 与类型
  var/                       私有媒体、日志，不入版本库
```

Python 目录放在 apps 下便于工程组织，但不是 npm package；不要假设 npm workspace 会安装或运行 Python。分别锁定 Node 依赖和 Python 依赖，补明确的启动说明后再增加根目录编排脚本。以上目录目前是蓝图，并未创建实现代码。

### 9.2 第一阶段新增数据表建议

| 表 | 核心信息 | 关键约束 |
| --- | --- | --- |
| schema_migrations | 版本、执行时间 | 迁移版本唯一 |
| robot_connectors | 本地实例、配置引用、最后观测时间 | 不存明文访问密钥 |
| device_sessions | connector、connection_epoch、标识范围、开始/结束 | 本地会话与稳定硬件 ID 分开 |
| device_grants | 用户、连接实例、role/scopes、revision、撤销时间 | 授权不能跨未知的新连接；撤销立即生效 |
| device_operations | 配对/应用启动、发起者、状态、期限、错误 | 只留脱敏摘要，不存配对码 |
| device_commands | commandId、幂等键、参数摘要、连接、授权版本、结果 | 用户与幂等键唯一；状态与时间可追溯 |
| device_media | 文件 ID、所属用户/命令、类型、大小、保留期 | 授权访问、受限路径 |
| device_events | 请求、确认、状态变化、收尾 | 关联 requestId/commandId，过滤敏感字段 |

个人授权至少区分 status、behavior、camera、microphone、audio 等 scope。owner 的断开权限不默认授给 viewer。排队指令在撤销后拒绝；运行中指令按实际停止能力收尾并记录，不能承诺所有动作瞬间撤回。

## 10. 业务模块怎样与硬件结合

### 10.1 实施顺序与模块边界

| 模块 | Web 和后端先做什么 | 硬件结合点 |
| --- | --- | --- |
| 工作台 | 聚合真实任务、课程、提醒、设备状态；空数据明确显示 | 提醒与完成反馈，不填虚假统计 |
| 待办 | 统一 taskId、标题、状态、计划日期、截止时间、复盘 | 完成后可选 happy；提醒到期播报 |
| 课程 | 学期、周次、节次、地点、重复规则与例外 | 课前提醒，避免按普通每日重复错误推算 |
| 日历 | 聚合任务、课程、个人事件，事件来源可追溯 | 使用同一提醒服务，不再生成另一套任务 |
| 社团 | 组织、成员角色、活动与参与关系 | 活动提醒；无权成员不能触发共享设备 |
| 资料 | 文件元数据、来源、权限、搜索与上传限制 | 后续语音查资料；下载不使用任意 URL 抓取 |
| 校园信息 | 来源、发布时间、有效期、人工维护或已授权数据源 | 可订阅播报；过期信息不继续推送 |
| 账本 | 收支、分类、退款、转账，金额存整数分 | 首期无需硬件控制；语音新增先确认 |
| 日记 | 私密内容、版本、情绪与草稿 | 语音转草稿后确认；不默认外传全文 |
| AI | 草稿生成、业务服务工具、用户确认、会话范围 | 语音输入和播报；不能绕过授权或写库规则 |
| 设备 | 状态、配对、授权、能力、指令与媒体 | 硬件联调入口 |

建议第一条产品闭环为：登录 → 工作台 → 设备状态 → 配对与授权 → happy / 拍照 → 新建待办 → 到期提醒 → 完成与反馈。确认这一条再扩展所有 11 个模块。

### 10.2 数据一致性

任务只存一份，在工作台、待办、日历展示同一 taskId。计划日期与截止时间分开，完成与复盘分开。时间戳按 UTC 存储，保留用户时区；纯日期和课程周次不粗暴转成 UTC 午夜。重复规则包含例外和 occurrenceId。

账本金额用整数分，明确退款和转账是否计入收支。日记默认私密，AI 生成作为版本化草稿；模型不能直接覆盖已保存内容。AI 调用现有业务 service，不自行执行 SQL 或生成设备终端命令。

## 11. 提醒如何真正可靠地在机器人上执行

页面 setTimeout 只能改善显示，不能承担正式提醒。提醒必须写数据库，由常驻执行进程扫描。

建议流程：业务事件生成 reminder occurrence → 数据库事务保存 occurrence 与待投递项 → 单一调度器持租约领取 → 检查当前授权、连接实例、能力、静音时段、过期策略 → 生成幂等 commandId → 经 RobotClient 执行 → 写结果与后续策略。

表建议增加 `reminders`、`reminder_occurrences`、`scheduler_leases`、`outbox`。以 reminderId + occurrenceAt 唯一约束防重复生成；取消任务同步取消未执行提醒。服务重启只恢复有明确状态的任务；发送后无完成证据的任务标 unknown，按功能策略决定提示，不能直接重复播报。

平台可以防止重复提交，不能在所有断网和断电情况下保证物理动作“严格只发生一次”。设备离线时按提醒有效期决定等待、跳过或转 Web 提示，过时提醒不默认集中补播。

关闭浏览器后，只要本机后端、调度器、connector、Runtime 与应用仍运行，可以继续执行。电脑关机、休眠或服务停止时无法保证按时播报，应在产品中说明。后续需要更强持续运行保障，再选常驻主机或独立本地代理部署。

## 12. AI 与语音开发路线

第一版采用半双工：点击开始 → 机器人录 PCM → 得到有效 WAV → 后端调用 ASR → 页面显示可修改转写 → Agent 生成操作草稿 → 用户确认 → 业务 service 执行 → TTS 音频 → 机器人播放。

ASR、语言模型和 TTS 是独立的软件服务选择，不能从 SDK 能录音/播放推断它自带校园问答。密钥只放后端，增加调用超时、额度、错误说明和隐私开关。

“明天下午提醒我交作业”等输入需要明确日期、时区、标题和缺失信息；模型输出经 schema 校验，并在写入前展示确认。删除、修改已有任务、账本记录、共享设备操作要检查权限和影响。配对码、鉴权 token、底层连接管理不得作为模型可自由调用的工具。

先验证文本 Agent 的业务工具，再接录音与播报。实时对话、全双工音频与视频另设阶段，先确认固件能力与资源竞争，不能直接把两条独立音频操作同时打开。

## 13. 开发阶段、交付物与通过条件

阶段不承诺固定天数；当前环境与设备版本未确认，先以交付条件推进。

| 阶段 | 要完成的内容 | 通过条件 |
| --- | --- | --- |
| P0 基线与修复 | SDK/Runtime/固件记录、环境定位；第 3 节 P0；Git/备份与迁移 | 能复现官方受管理应用基线，保留证据；认证和数据升级不阻碍硬件模块 |
| P1 业务入口 | 主布局、受保护路由、工作台、设备页骨架 | 登录真正进入 /app；页面状态和空数据表达真实 |
| P2 只读设备链路 | RobotClient、connector、Runtime 发现、状态快照 | 缺组件、应用未运行、机器人离线、快照过期均区分显示 |
| P3 配对与授权 | PairingOperation、可信本地确认、DeviceGrant、取消/断开 | 错误码、占用、取消竞态可处理；其他账号不能直接认领或控制 |
| P4 最小硬件闭环 | 单 worker、白名单、happy、单张照片、结果与私有媒体 | 动作实际完成；JPEG 可解码并显示；重复点击只产生一条逻辑指令 |
| P5 任务与提醒 | 待办、基础课程/日历、调度器、幂等与到期策略 | 浏览器关闭仍可执行；进程重启与离线不造成无条件重复播报 |
| P6 扩展业务 | 社团、资料、信息、账本、日记 | 权限与数据一致性完成，使用真实或明确标记的演示数据 |
| P7 AI 与语音 | 文本工具、ASR、草稿确认、TTS、PCM 录播 | 转写可纠正；业务写入有确认；播放和录音结束后资源可再次使用 |
| P8 长期运行 | 服务监督、恢复、升级、备份、部署与必要媒体专题 | 异常退出有明确状态；恢复不自动重放不确定指令；版本可回滚 |

第一轮对外演示应限定到 P4 或 P5 已通过的范围，不应宣称全模块、全能力已经完成。

## 14. 必须做的联调验收清单

本节是开发后的验收计划，本次未执行这些检查。

| 场景 | 应观察的结果 |
| --- | --- |
| 未安装/未启动 Runtime，connector 不可达 | 页面指出缺失环节；不显示笼统“机器人离线” |
| Runtime 在线、应用退出、机器人已连接 | 配对状态仍可读；控制关闭，允许可信用户启动固定应用 |
| 已连接再打开页面 | 复用当前连接，等待授权；不自动重配或自动授给新账号 |
| 错误码/过期码/网络隔离 | 配对失败有原因和重试路径；请求接受不视为成功 |
| 配对将完成时取消、两页同时配对 | 单一操作占用；核对最终连接状态；不并发覆盖请求 |
| 两个账号、撤销授权、账号禁用 | 每个状态/指令/媒体接口验证归属；排队命令被拒绝 |
| Runtime 重启或设备替换 | 无稳定 ID 时重新确认授权；旧授权不跨未知新连接 |
| 短暂掉线后同会话重连 | 正确显示 reconnecting；不盲目重复动作，检查会话连续性 |
| happy 调用返回、Job 完成、人工观察 | 三者分别记录；有动作完成证据才报成功 |
| 拍照超时、磁盘满、文件无效 | 不自动重拍；操作与文件保存错误清晰；媒体不会泄露 |
| Web 超时/离页、worker/connector 异常退出 | 原指令保持可追踪；未知结果不变成自动重发 |
| 录音、播放、停止后再次执行 | 有效 WAV、格式正确、播放确认、停止确认、资源可复用 |
| 多标签页与 2 秒状态轮询 | 无限流误伤、旧请求覆盖、卸载后的持续轮询 |
| 提醒重复领取、服务重启、电脑休眠 | 无重复生成；不确定投递保留记录；过期策略与运行条件明确 |

测试分层：共享 schema/业务单元检查、connector 使用模拟 Runtime、worker 使用假 SDK、Web 状态页面检查、最后真机验收。模拟通过只能证明流程逻辑；硬件动作、摄像头、音频效果和资源释放需要设备证据与人工观察。

## 15. 运行、排障与未来部署

### 15.1 开发启动顺序

1. 先完成兼容性记录，定位真实 Python 环境和 Runtime 状态目录。
2. 确认机器人网络与实际菜单，使用官方示例复现基线。
3. 启动 Runtime，再启动 connector；connector 初始不启动未知路径应用。
4. 在配对状态满足后，由可信操作者启动允许的 robot-app；worker 握手并报告 ready。
5. 启动 Express 和 Web，后续启用提醒执行进程。
6. 通过状态页逐层检查，再发第一条白名单指令。

已有 Web/Express 可用项目现有启动命令；Python 启动入口要等新增工程完成后写入运行手册。当前不能声称已经存在 connector 的启动命令或根目录一键硬件启动。

connector 监督只允许固定应用目录与固定可执行文件，参数用列表传入，不拼接 shell；对启动、退出、重试设退避和上限。应用退出不能让配对控制平面消失。停止顺序先拒绝新指令，再收尾活动任务、退出应用和服务；物理断开是否执行由用户操作语义决定。

### 15.2 排障要看什么

日志串联 `requestId → operationId/commandId → Runtime/SDK 结果`，记录开始、结束、状态和脱敏错误。配对码、token、密码、完整录音/日记不写普通日志。保留有限日志与媒体，后台清理过期数据。

排障顺序：Web 请求与权限 → Express RobotClient → connector 健康与配置 → Runtime 管理状态 → Application ready → 机器人连接与 capabilities → SDK 返回/实际效果。先定位层级，再重启相关组件；不要一律清数据库或重新配对。

### 15.3 云端路线

第一版在同一 Windows 本地开发最快。以后将 Web/业务后端放云端，云端的 127.0.0.1 不会连接用户电脑的 Runtime。需要本机 connector 主动发起经过认证的出站长连接，与云端关联账号、实例和授权，处理断线、重放、升级和远程撤销。

不要直接把 Runtime、connector 或设备端口暴露到互联网。实时媒体另设计带权限和会话生命周期的传输路径；已有媒体示例的固件要求不能泛化成所有硬件都能使用。

## 16. 对两份指南的具体优化建议

| 原指南内容 | 可以保留 | 对本项目的调整 |
| --- | --- | --- |
| 四层应用与 Runtime 分工 | 保留 | 明确业务后端保留 Express，Python connector 与 robot-app 新增 |
| FastAPI、SQLAlchemy、Alembic 建议 | Python connector 可采用 FastAPI | 不额外创建第二套业务数据库或并行迁移管理；ORM 不是接 SDK 的前置条件 |
| 曾成功配对、happy、my_app | 作为历史基线 | 加日期、机器、版本、路径和真机证据；当前环境重新登记 |
| 设备绑定流程 | 保留分阶段思想 | 明确物理连接、账号授权、设备稳定 ID 的区别 |
| 状态轮询与超时 | 保留状态细分 | 与当前 60 次/分钟限流协调；状态失败不等于设备断开 |
| SDK 能力清单 | 作为候选能力 | 增加安装版本、固件能力、完成结果、停止/收尾、资源占用与验收 |
| 音频概览 | 保留 PCM 录制用途 | 明确 raw Opus 与 PCM/WAV，不混淆；先半双工 |
| 后续完整业务与 Agent | 保留产品方向 | 按闭环分期交付，统一任务/提醒数据，写操作有确认 |
| 部署与环境命令 | 作为参考 | 按实际路径、环境和锁定版本重写项目运行手册，不直接执行文档命令 |

完整说明必须同时说明“现在已有什么”和“下一步准备做什么”。建议每次交付更新功能状态、版本矩阵、验收证据和已知限制，避免设计稿、SDK 概览或历史测试被理解为当前项目完成度。

## 17. 兼容性登记与开工准备

另附 `SDK_COMPATIBILITY.md`，记录以下项：机器与操作系统；Node/Python 环境路径；SDK wheel 版本；Runtime 版本与 control_url；SDK 示例/源码版本；固件与设备标识来源；能力快照；资源基线；happy、JPEG、PCM、播放及停止结果；网络与人工观察。

本机已确认 `C:\Users\win11\anaconda3\envs\watcherobot`，Python 3.11.16、SDK 0.1.10，14 项常规依赖元数据版本满足 SDK 声明。官方生成文件、本机 manifest 与后续模块职责详见 `HARDWARE_DEVELOPMENT_PLAN.md`；实际 Runtime 与设备仍待验证。

“官方最新”“pip 安装成功”“示例能启动”都不是兼容性验收结论。保存一套实际通过的组合，再升级并回归。版本未知处保留“待填写”，不从 PDF 的宽版本范围或官方 main 推断实际安装版本。

当前建议直接从 P0 开始，完成后优先交付 P1-P4。第一批具体代码工作是：修复认证入口与 P0 问题，新增设备只读状态链路，再做配对与授权，最后接 happy 和单张照片。

## 18. 来源与阅读定位

### 用户提供资料

- `C:\Users\win11\Downloads\校园智能伙伴_项目创建与设备绑定实施指南_v3.0.pdf`，19 页：第 1-6 页基线、分层和环境；第 7-12 页配对、状态、接口与授权；第 13-18 页应用执行、业务、分阶段联调与部署；第 19 页来源链接。本说明完整阅读后按当前工程调整。
- `C:\Users\win11\Downloads\WatcheRobot SDK 开发指南.pdf`，8 页：第 1-7 页安装、项目、启动和示例；第 8 页能力概览。由用户指定的 Luna 6 max 子智能体补充 SDK 说明并对照官方当前源码。
- 项目内 `docs/校园智能伙伴_模块功能与UI设计说明_v1.0.pdf`、`UI` 与现有文档：产品模块和视觉规划；不能代替实现证据。

### 官方参考

- [WatcheRobot Python SDK](https://github.com/orulink-ai/WatcheRobot_python_sdk)：受管理应用与开发边界。
- [Runtime 协议](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/contracts/runtime-profile-index.md)：端口、连接状态、身份与通道。
- [Runtime 管理 REST](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/src/watcherobot/runtime/daemon/control/rest.py)：状态、配对、取消、断开。
- [共享 Runtime 说明](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/shared-runtime.zh-CN.md)：Runtime 与应用生命周期。
- [SDK Media Lab](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/examples/sdk_media_lab/README.md)：本机网页案例与媒体联调限制。
- [Media Lab 服务](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/examples/sdk_media_lab/service.py)：能力适配与结果处理参考。
- [Robot API](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/src/watcherobot/robot.py)、[Job](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/src/watcherobot/job.py)：调用与完成语义。
- [麦克风合同](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/microphone-audio.md)：Opus/PCM/WAV 的区别。

查询日期为 2026-10-01，链接 main 会继续变化，实际实施应登记对应版本/提交。本文中的 ORULINK API、表名、目录、队列、授权和阶段为项目建议设计，不是厂商现成能力。
