# ORULINK 本机硬件环境与应用文件创建方案

> 阶段说明：本文保留创建前的分析记录。2026-10-01 后续已执行官方初始化，创建 `apps/robot-app` 和 `apps/robot-connector`，并整理 Web/新 UI 资源。当前文件位置和完成度以 [CURRENT_STATUS.md](CURRENT_STATUS.md) 为准；下文“未创建/本轮仅设计”描述的是前一阶段。

日期：2026-10-01 | 阶段：分析与设计 | 本轮不创建实现代码、不安装/升级环境、不操作设备

本说明是本轮方案的重点入口：本机已有条件、后续应用位置、SDK 自动生成文件、我们需要开发的文件职责，以及与 Web 联调的顺序。配套集成说明和页面工程设计提供完整架构与产品边界。

## 1. 本机真实环境

用户已创建 Conda 环境。Luna 6 max 定位后，主任务用同一解释器复核 SDK/依赖元数据及本机应用创建模板。

| 项目 | 已确认的实际值 |
| --- | --- |
| Conda 根目录 | `C:\Users\win11\anaconda3` |
| Conda 程序 | `C:\Users\win11\anaconda3\Scripts\conda.exe` |
| 硬件开发环境 | `C:\Users\win11\anaconda3\envs\watcherobot` |
| Python | 环境内 `python.exe`，3.11.16，Windows AMD64 |
| SDK | `watcherobot 0.1.10`，通过分发元数据确认 |
| SDK 源码位置 | 环境内 `Lib\site-packages\watcherobot` |
| SDK 创建器 | `watcherobot\application\project.py` |
| 其他环境 | base、python、data_env、env_shijue；不改动 |
| 现有 Web 工程 | `D:\desktop\ORULINK`；apps 目前为 web、server |
| 自建 SDK 应用 | 已检查目录未发现 app.json，尚需定位历史应用或在建议目录新建 |
| 指南中的 my_app | `C:\Users\win11\my_app` 本轮不存在 |
| Runtime/真机 | 尚未获取实际版本、状态、配对与功能证据 |

当前 shell 的 PATH 未找到 conda/watcherobot，不等于没有环境。环境通过登记文件、PowerShell 初始化、Conda 绝对路径环境列表和 Python 元数据确认。未激活、安装、升级、克隆环境，未导入 SDK 或调用设备命令。

SDK 普通依赖元数据已复核：av 16.1.0、bleak 3.0.2、colorama 0.4.6、esptool 5.4.0、fastapi 0.142.2、huggingface-hub 1.33.0、keyring 25.7.0、packaging 26.3、pillow 12.3.0、psutil 7.2.2、pyserial 3.5、starlette 0.52.1、uvicorn 0.54.0、websockets 15.0.1。14 项均满足 watcherobot 声明范围。

元数据检查不等于全环境依赖测试、导入测试或真机兼容性验证。

**现有 watcherobot 环境适合作为开发起点，没有证据要求重新安装 Conda 或升级 SDK。** 实施前保存环境版本基线，新增依赖按真实需求处理，不混入 base/视觉实验环境或系统 Python。

### 环境与应用目录的区别

Conda 环境保存解释器和依赖，应用目录保存自己的项目。不能把 app.py、业务模块、媒体写进 SDK 的 site-packages，也不把修改厂商 SDK 当成普通项目开发。

Runtime 可能来自另一安装来源，受管理应用也可能使用不同受控解释器。Conda SDK 0.1.10 不证明运行中的 Runtime 或应用 SDK 同样为 0.1.10，需分别登记。编辑器和启动配置应选实际解释器，不能只依赖全局 PATH。

## 2. 后续建议创建的位置

| 项目 | 建议绝对目录 | 用途 |
| --- | --- | --- |
| robot-app | `D:\desktop\ORULINK\apps\robot-app` | 官方 Runtime 管理，执行 SDK 白名单能力 |
| robot-connector | `D:\desktop\ORULINK\apps\robot-connector` | 本机状态、配对、应用监督及 Express 指令桥接 |
| 私有运行数据 | `C:\Users\win11\AppData\Local\ORULINK\robot-data` | 后续配置的媒体/日志，不进入源码或公共 Web 目录 |

上述目录仅为方案，本轮未创建。Web/server 留在原位置。另有 `D:\desktop\Robot`、`D:\desktop\robot_ts`，不把它们未经确认当成 SDK 应用，不移动或覆盖。

初期可复用 watcherobot 环境执行 Python 项目；若 connector 后续出现依赖冲突，再决定建立独立环境。不是现在必须再建 Conda。Python 项目放 apps 下便于组织，但不因此成为 npm workspace。

## 3. 当前 SDK 创建器实际生成的五个文件

本机 0.1.10 的 project.py 已只读核实，正式创建阶段采用官方 app init 流程，不手写一套猜测的 manifest。

| 文件 | 来源与职责 | 创建后开发内容 |
| --- | --- | --- |
| `app.json` | 官方 manifest | 核对身份、平台、兼容范围和应用依赖 |
| `app.py` | 受管理入口与 hello/happy 示例 | 先复现基线，后演进为薄入口、worker 与收尾协调 |
| `icon.svg` | 默认图标 | 后续按品牌替换 |
| `.gitignore` | Python 缓存、环境与密钥排除 | 与仓库规则协调，加入媒体/日志排除 |
| `README.md` | 初始开发说明 | 补真实环境、版本、运行方式与验收限制 |

生成器当前使用 schema_version 2、初始应用版本 0.1.0，按目录派生 local 应用 ID。用本机 0.1.10 生成时，默认 SDK 范围为 `>=0.1.10,<0.2`，不是旧 PDF 示例中的 `>=0.1.1,<0.2`。

manifest 包含 name、description、author、icon、dependencies、supported_host_platforms。首期声明实际 Windows 范围；不要任意新增假的 entrypoint、机器人权限、Web 用户或端口字段。当前默认入口为 app.py，ORULINK 用户授权另由业务后端管理。

官方模板不自动生成我们的 Web 桥、dispatcher、业务表、pyproject.toml 或 requirements.txt。厂商 SDK wheel 的来源受官方应用规则约束，不在 dependencies 中随意替换。宽兼容范围不能代替实际通过的版本组合。

创建器要求目标目录尚不存在，以防覆盖既有工程；因此先确认目录，再按官方流程创建。本轮未运行任何创建或启动命令。

## 4. robot-app：第一批要开发的文件内容

第一批只做行为与单张照片。下表是计划，不创建空实现或代码片段。

| 计划文件 | 开发职责 | 完成标准 |
| --- | --- | --- |
| `app.py` | 进入 ApplicationContext、建立 worker、等待停机、统一退出 | 受管理启动/ready/退出可追踪；不自行连接机器人底层 socket |
| `campus_robot/__init__.py` | 本项目包边界 | 不放业务逻辑 |
| `campus_robot/config.py` | 受限配置、通道、媒体根、上限、凭证引用 | 不接受客户端任意 URL/路径 |
| `campus_robot/channel.py` | 私有连接、版本、握手、心跳与 generation | 旧实例消息拒绝，浏览器不能接入 |
| `campus_robot/contracts.py` | envelope、命令白名单、结果和错误校验 | 期限、连接实例、参数明确 |
| `campus_robot/dispatcher.py` | 生命周期、执行前复核、去重、执行槽、结果 | 区分受理/运行/完成；停止走独立路径 |
| `campus_robot/capabilities.py` | device_info、实际能力与验证快照 | unknown/advertised/verified/unsupported 分开 |
| `campus_robot/resources.py` | 租约 owner、原子申请、忙碌与停止待确认 | 首期普通操作串行；停止不被长操作阻塞 |
| `campus_robot/adapters/behavior.py` | happy 参数、Job、wait、取消/stop | 设备完成证据；不盲目重复 |
| `campus_robot/adapters/camera.py` | 单张 JPEG、超时、结果与保存协调 | 可解码 JPEG；超时与保存失败分开 |
| `campus_robot/media.py` | 受控命名、临时文件、校验、原子提交 | 文件大小/类型限制，交付媒体 ID 而非任意路径 |
| `campus_robot/shutdown.py` | 拒绝新工作、有限收尾、关闭流与上下文 | 停止未确认保留 pending/unknown，不虚报已释放 |
| `docs/ACCEPTANCE.md` | 官方基线及真机版本/验收记录 | 日期、证据、失败与不支持项可追溯 |

文件职责可先集中成少量可维护模块，再按实际复杂度拆分；不要求一开始每项都独立成类或服务。app.py 不同时承载认证、数据库、课程、提醒调度、AI 和设备调用。

后续通过基线后增加 microphone.py、audio.py 等 adapter。ASR/Agent/TTS 编排仍在后端；实时预览、RTC、视觉各另设模块和验收，不混入第一版拍照。

## 5. robot-connector：第一批要开发的文件内容

| 计划文件 | 开发职责 | 完成标准 |
| --- | --- | --- |
| `pyproject.toml` / 锁定清单 | 依赖、解释器范围、入口、锁定策略 | 与厂商 manifest 区分，不复制整个 SDK 依赖树 |
| `src/orulink_connector/main.py` | 私有 API 与启停 | 本机监听、健康信息明确 |
| `config.py` | SDK/CLI 绝对路径、固定应用、端口、凭证、上限 | 不依赖未知 PATH，不拼接 shell |
| `runtime_adapter.py` | 管理地址发现/校验与官方 REST 适配 | 类型化 status/devices/pair/cancel/disconnect |
| `state.py` | 单写快照、freshness、epoch、generation、revision | 旧消息不覆盖；失败标 stale 而非伪造离线 |
| `pairing.py` | 单槽配对/取消/断开互斥与 operation | 202 非成功；竞态后核对最终状态 |
| `supervisor.py` | 固定应用受管理启动、ready 等待、停机与退避 | 子进程存活非 ready；不直接 python app.py |
| `worker_channel.py` | 认证通道、心跳、消息版本 | 无浏览器直连，无旧 worker 串状态 |
| `commands.py` | 授权快照、队列、去重、分发、结果归并 | 执行前复核 epoch/revision/期限；未知结果不重发 |
| `diagnostics.py` | 健康摘要、关联 ID、脱敏日志 | 有限保留，无码/密钥/隐私媒体 |
| `README.md` | 实际启动、端口、配置、排障 | 可定位已有环境，不假设新环境 |

业务授权、命令持久记录和媒体归属仍由 Express 负责，connector 不再建立第二套账号/业务数据库。

本机 0.1.10 的 CLI/REST 源码有 application/start 和 application/stop 管理路径；这不代表可任意启动目录。首期沿官方受管理 app run 流程选定固定应用，核对注册/启动关系，不猜请求协议或把管理 API 公开给网页。

## 6. 与现有 Web 怎样衔接

后端在 integrations/robot 创建唯一 RobotClient，统一 connector 地址、鉴权、超时、schema 与错误。设备 service 先验证用户状态、授权、连接实例，再保存/提交指令，按异步 ID 追踪结果。

前端先做状态页，再做配对/本机可信授权，再开放 happy/拍照。设计稿里的固定编号、型号、电量、自检必须由真实数据替代；未知留空。首次只做实际配对码，不提前做无合同的扫码/编号绑定。

五种证据分开：Web 请求接收 → worker 受理 → SDK 返回 → 动作完成/停止确认 → 媒体校验保存并可授权访问。动作完成但文件写入失败，要分别记录硬件成功与媒体交付失败；声音和画面另需人工观察。

设备指令不能因网络超时盲目重试；账号 token 刷新后的请求重放也必须复用幂等键。独立停止路径不可排在它要停止的长任务后；取消异步等待不会停止线程/硬件。

## 7. 正式创建和联调的顺序

| 顺序 | 后续实施 | 要留下的证据 |
| --- | --- | --- |
| 1 | 保存环境与工程基线 | Python/SDK/依赖版本、数据备份、现有应用位置 |
| 2 | 定位实际 Runtime 和应用解释器 | 安装来源、版本、状态目录、control_url；与 Conda SDK 分开 |
| 3 | 定位历史应用或确认新目录 | 防重复和覆盖；现有基线保留 |
| 4 | 官方创建器生成五个文件 | manifest、平台与兼容范围 |
| 5 | 先运行官方受管理基线 | ready/退出与真机 happy 分开记录 |
| 6 | 获取设备/固件/能力快照 | 标识来源、媒体能力和资源信息 |
| 7 | 增加自己的 worker 模块 | 握手、去重、Job 完成、JPEG 和异常收尾 |
| 8 | 接通 connector → Express → Web | 授权、操作 ID、真实结果、私有媒体与错误 |

本轮仅到环境/源码只读确认。后续创建和真机操作是实施阶段，不把本表当成已经执行的动作。

## 8. 分期开发范围

第一批先能启动、可读状态：官方应用基线、connector 状态、RobotClient、设备页。第二批做单槽配对、本机管理员确认和 DeviceGrant。第三批做 happy/JPEG、指令生命周期与私有媒体，形成最小真机闭环。

第四批增加待办、常驻提醒调度、PCM 录音与音频播放，验证普通录音/播放互斥和停止。第五批做文本 Agent 工具确认、ASR/TTS 与其他业务。实时媒体、视觉与固件升级独立评估。

SDK 已安装不代表全功能完成。第一次联调不需要所有传感器、复杂微服务或第二套数据库；优先可靠连接、授权、执行和记录一条真实指令。

## 9. 当前待核实项

Runtime 真实版本/地址/运行与配对状态；受管理应用实际 SDK/解释器；历史应用路径；实物型号/固件/资源包与稳定 ID；相机 JPEG、PCM/播放、停止/资源回收；校园网络互通与广播条件。

已检查应用路径的结论只限 D:\desktop、用户 Downloads/Documents/Desktop 等范围，不能据此断言全盘没有应用。进程名未发现 Watcherobot 也不能代替 Runtime 状态检查。

## 10. 来源

用户两份 PDF、ORULINK 当前源码、Luna 6 max 只读盘点、本机 watcherobot 0.1.10 的 project.py、manifest.py、launcher.py、cli.py、robot.py 与管理 REST 源码。官方网络 main 作为补充；本机模板事实优先于旧 PDF 示例。
