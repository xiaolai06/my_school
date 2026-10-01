# ORULINK SDK 与硬件兼容性登记表

日期：2026-10-01 | 状态：Conda/SDK 已确认，官方应用已创建，Runtime 与真机待验证 | 关联：[当前工程说明](CURRENT_STATUS.md)、`WEB_HARDWARE_INTEGRATION.md`

## 1. 当前已知与证据

| 项目 | 当前记录 |
| --- | --- |
| 工程 | `D:\desktop\ORULINK`，React/Express/SQLite 认证工程 + 两个 Python 工程基础 |
| 历史基线 | 用户实施指南记载曾配对成功、happy 示例可运行；本次未复现 |
| 当前终端 | PATH 未发现 watcherobot/conda；绝对路径已找到 Anaconda 和 watcherobot 环境 |
| 文档应用路径 | `C:\Users\win11\my_app` 检查时不存在；本次官方初始化的实际目录是 `D:\desktop\ORULINK\apps\robot-app` |
| 官方参考 | 2026-10-01 查阅官方 main；不等于已安装 wheel |
| 本次真机动作 | 未执行 |

## 2. 环境与版本：实际确认后填写

| 项目 | 实际值 | 证据/说明 |
| --- | --- | --- |
| 机器/操作系统 | 待填写 | 主机代号、Windows 版本 |
| Node/npm | 24.19.0 / 11.17.0 | 当前终端已确认；Node 满足项目要求 |
| Python 路径/版本 | `C:\Users\win11\anaconda3\envs\watcherobot\python.exe`，3.11.16 | 已只读确认，Windows AMD64 |
| 原基线 Python 环境 | `C:\Users\win11\anaconda3\envs\watcherobot` | 保留现环境，不改 base/其他环境 |
| SDK 包/wheel 版本 | watcherobot 0.1.10 | 同一解释器元数据；14 项常规依赖版本满足声明 |
| Runtime 版本/安装来源 | 待填写 | 不能只用 SDK 版本代替 |
| Runtime 状态目录/control_url | 待填写 | 实际发现结果；仅保存非敏感信息 |
| SDK 示例源码版本/提交 | 待填写 | 与 wheel 区分 |
| robot-app 路径/manifest/版本 | `D:\desktop\ORULINK\apps\robot-app`，已实际创建；ID local.orulink.robot | 官方 app init 成功；实际 app.json 为 schema 2、应用 0.1.0、SDK >=0.1.10,<0.2、Windows；app.py 保留生成示例且未运行 |
| robot-connector | `D:\desktop\ORULINK\apps\robot-connector`，基础已创建 | FastAPI 0.142.2、Uvicorn 0.54.0；健康/私有状态代码已写，未启动或接 Runtime |
| 固件/资源包版本 | 待填写 | device_info、设备屏幕或官方工具的证据 |
| 真实设备 ID | 待填写/未提供 | 写来源；无稳定 ID 时标 local_session |
| connectorId/connectionEpoch | 待填写 | 本地实例与本次连接身份 |
| 网络与设备地址 | 待填写 | 地址只用于网络诊断，不用作稳定身份 |
| capability 快照 | 待填写 | 获取时间、实际能力清单 |
| 隐私/静音/授权设置 | 待填写 | owner 与 camera/microphone/audio scopes |

不要记录配对码、密码、访问密钥和真实录音内容。

## 3. 真机验收记录

| 项目 | SDK/平台证据 | 人工/文件证据 | 结果 |
| --- | --- | --- | --- |
| 受管理应用启动 | ApplicationContext ready、正常退出 | 无设备时单独记录离线启动 | 待验证 |
| 配对 | operation 终态与 Runtime connected | 设备当前菜单/连接表现 | 待验证 |
| 平台授权 | user、grantRevision、connectionEpoch | 第二账号无法直接控制 | 待验证 |
| happy | commandId、Job 完成/错误 | 实际动作或表情观察 | 待验证 |
| 单张照片 | capture 返回、文件大小与可解码 JPEG | Web 授权查看成功 | 待验证 |
| PCM 录音 | 时长、采样率、声道、位宽、丢帧/解码失败 | 有效 WAV 与实际录音内容 | 待验证 |
| 音频播放 | playback 完成状态 | 实际可听声音 | 待验证 |
| 停止/取消 | stop/cancel 确认或未确认状态 | 停止后资源可再次使用 | 待验证 |
| 重复开始/停止 | 前后资源快照、错误趋势 | 重复轮次和间隔记录 | 待验证 |
| worker/Runtime 重启 | 原指令 unknown、授权连续性处理 | 没有盲目重播/串设备授权 | 待验证 |
| 离线/恢复 | 状态新鲜度、重连记录 | 未过期提醒按策略处理 | 待验证 |

结果只填“通过/失败/不支持/未完成”，附日期与证据位置。API 返回、模拟检查和人眼/耳朵观察分开，不能互相代替。

## 4. 通过后冻结的组合

基线编号：待填写。SDK/Runtime/固件/资源包/应用版本：待填写。已通过能力：待填写。未通过与不可用能力：待填写。升级回滚位置：待填写。

升级先保留基线，验证相同验收项目，再决定切换。PDF 旧示例的 `>=0.1.1,<0.2` 或本机生成器默认的 `>=0.1.10,<0.2` 范围，均不能代替实际通过的组合。
