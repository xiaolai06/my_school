# 拾光校园 · ORULINK

**让校园事务可以开口安排，让桌面机器人参与学习与生活。**

拾光校园是一套结合 Web 管理平台、AI 助手与 WatcheRobot 桌面机器人的校园学习生活应用。课程、待办、项目、日历、社团、资料、账本和日记保存在同一业务系统中，用户既可以在网页管理，也可以通过机器人语音查询和操作，并在网页核对真实结果。

例如，说“新增一个个人待办，明晚九点前整理实验报告”，助手通过业务工具保存记录；继续说“改成十点”或“撤销刚才的修改”，系统根据实际记录、权限和版本处理。学习时，可以开启专注计时与机器人陪伴，在约定时间收到声音提醒。

版本：0.1.0。文档整理日期：2026-10-26。本文件是产品介绍、模块功能、SDK 接入、运行与语音部署的统一说明；第三方素材许可与来源记录独立保留。

> 当前以 Windows 本机为主要运行环境。“已实现”表示源码具备流程，不替代特定模型、固件与真实设备的联调验收。本仓库是完整平台源码，不是已验证可以从应用广场一键安装的独立分发包。

## 阅读导航

- [产品定位与核心功能](#产品定位与核心功能)
- [各模块详细功能](#各模块详细功能)
- [使用到的 SDK 能力](#使用到的-sdk-能力)
- [系统组成与数据链路](#系统组成与数据链路)
- [快速启动](#快速启动)
- [首次安装与配置](#首次安装与配置)
- [手动启动与停止](#手动启动与停止)
- [语音识别与声音输出部署](#语音识别与声音输出部署)
- [已知限制与运行注意事项](#已知限制与运行注意事项)
- [验证与常见问题](#验证与常见问题)
- [GitHub 发布记录与应用广场](#github-发布记录与应用广场)
- [开发结构与接口](#开发结构与接口)

## 产品定位与核心功能

面向需要集中管理学习与生活记录的学生，以及开发业务型机器人应用的开发者，提供三个相互连接的部分：

1. **校园工作区**：管理课程、任务、项目协作、日历、社团、资料成果、个人记账和日记。
2. **可执行 AI 助手**：查询真实记录、引用来源和生成计划；个人白名单操作直接保存并提供可用撤销，共享操作先核对再执行。
3. **桌面机器人伙伴**：通过语音、表情、动作、音乐、提醒和专注反馈参与日常使用。

| 核心能力 | 实现内容 | 使用示例 |
| --- | --- | --- |
| 真实安排查询 | 查询当前账号的课程、待办、日历和提醒，说明日期范围与来源 | “明天有哪些课程和待办？” |
| 自然语言记录 | 创建、修改和处理有权限的个人任务、日程、日记、账目等 | “记录午餐支出二十五元。” |
| 连续追问 | 结合对话中的真实记录定位对象并读取最新版本 | “把刚才那笔改成二十八元。” |
| 结果与撤销 | 返回保存回执，对支持的个人操作按版本补偿撤销 | “撤销刚才的修改。” |
| 计划与来源 | 多步骤计划、工具进度、来源引用与覆盖范围说明 | “先查明晚空档，再给我安排建议。” |
| 定时与自动提醒 | 单次、每天、工作日提醒，每日简报、课前和截止前规则 | 在校园信息设置，可选机器人播报 |
| 专注陪伴 | 开始、暂停、继续、结束计时，关联任务及阶段反馈 | 网页操作，或在已开启的语音会话中控制 |
| 机器人交互 | 动作、表情、拍照、录音、播放、音乐、摄像头和独立人脸跟踪 | 设备页按能力主动授权 |
| 文字语音共用业务 | 语音识别文字进入同一账号 Agent 与领域服务 | 设备页配置并开启语音对话 |

当前有 **11 个主要网页入口**，另含认证流程。Agent 经临时内存实例核对为 **13 个模块、161 项注册工具**；工具按需加载，这不是单轮同时发送的工具数，也不表示每个账号均有全部权限。

## 各模块详细功能

### 1. 账号与登录

- 注册、学号/邮箱登录、记住登录、注销、验证码密码重置和当前用户查询。
- 短期访问令牌、HttpOnly 刷新 Cookie、令牌轮换、会话撤销及业务身份复核。
- 字段与唯一性校验、scrypt 密码哈希、限流；账号切换时清理旧账号视图和草稿。
- 尚无学校 SSO/CAS、校园实名核验、完整个人设置；真实邮件/短信验证码渠道未接入。

### 2. 工作台 `/app`

- 聚合近期课程、待办计划、日程、快捷入口、项目进展和生活成长摘要。
- 各模块独立加载，区分加载、失败和没有记录，不自动向正式库写入演示数据。
- 公共导航、功能名称搜索、快捷创建、响应式侧栏及页面代码按需加载/预取。
- 公共搜索是页面/功能导航，不是全业务数据全文搜索。

### 3. 课程与项目 `/app/courses`

- 学期起止日期、第一教学周与时区；课程名称、教师、地点、颜色及学期关联。
- 每门课程多段安排、教学周范围、每周/单周/双周与固定日期，由服务端生成实际课次。
- 课程规则编辑、详情及下一节课信息；停课/调课例外已有后端接口，不等于完整专用调整界面。
- 作业、考试关联统一任务；个人/组织项目包含截止、标签、成员、分工和任务。
- 联系人申请、接受/拒绝/撤回/解除；成员来自真实联系人或共同组织伙伴，需显式加入项目。
- 项目界面进度按有效叶子任务推导；Agent 部分统计另有包含子任务的口径，以实际结果说明为准。
- 尚无教务同步、成绩、考勤和完整任务提交审核流程。

### 4. 待办与计划 `/app/tasks`

- 个人待办、作业、考试、项目任务和组织任务复用统一 Task 模型。
- 创建、编辑、开始、完成、取消、重开、删除；最多 30 层子任务、负责人和计划/开始/截止时间。
- 按关键词、状态、来源、分类、优先级和日期筛选，支持自动截止优先级与手动优先级。
- 后端校验循环依赖、父子状态、截止约束和有效成员；自定义负责人姓名只作标注，不授予权限。
- 本人一次性任务提醒、参考文字/链接/路径说明；不上传或读取原附件。
- 周期任务系列与完整验收流未实现；周期“提醒”不等于周期“任务”。

### 5. 校园日历 `/app/calendar`

- 聚合真实课次、任务计划/开始/截止、项目截止、可见组织活动和个人日程。
- 周课表、月历、日期跳转、来源筛选和详情；保存来源 ID、版本与返回入口。
- 新增、修改、取消个人日程，支持全天/定时、自定义类别、地点与说明。
- 来源投影回原模块修改；区分纯日期、UTC 时间点和校园时区。
- 未接 Google/Outlook 或学校日历同步。

### 6. 社团与组织 `/app/organizations`

- 多组织及名称、介绍、分类、品牌色、标语、联系/招募说明、Logo、封面和相册。
- owner/manager/member 权限与展示职务分开；邀请、加入码申请、审核、撤回和拒绝。
- 成员调整、移除、退出、所有权交接；组织任务复用统一 Task。
- 公告、置顶、过期、可见性；活动的草稿/发布/取消/完成、时间地点、封面、报名窗口与容量。
- 报名/取消报名、权限内名单和本人事项提醒；容量与重复报名由服务端检查。
- 当前不是全校公开社团发现、实名组织认证或跨账号强制广播平台。

### 7. 资料与成果 `/app/resources`

- 登记名称、类型、完整路径文字、分类、标签、说明和展示图片。
- 站内目录最多 8 层，只管理元信息，不创建、移动或删除磁盘原文件。
- 收藏 HTTP(S) 链接及说明，不自动抓取网页正文或第三方图片。
- 竞赛、学术、实践、志愿、证书、荣誉等成果，记录单位、等级、贡献、日期、证书信息及志愿时长。
- 成果关联本人已登记资料；支持图片、分类、搜索和筛选。
- 可另行显式登记正文，供助手查找/总结及学习小测；没有通用 PDF/Office 上传、OCR、自动解析或向量 RAG。

### 8. 校园信息与学习陪伴 `/app/campus`

- 今日简报汇总本人安排、待办、提醒和已接入消息。
- 单次/每天/工作日提醒，新建、修改、延后、取消、完成、已读及送达历史。
- 每日简报、课前、截止前自动提醒，随来源改期/完成/权限变化更新；可选机器人播报。
- 显式添加 RSS/Atom/JSON 来源并同步，保留原文与更新时间；订阅内容不作为 Agent 指令。
- 专注开始/暂停/继续/结束、关联任务及到时通知；可选阶段播报、表情和已授权轻动作。
- 根据登记正文生成概念填空小测、原文核对及复习安排，采用文字匹配，不宣称语义评分。
- 后端调度；网页送达、设备播放完成、已读与任务完成分别记录。

### 9. 生活账本 `/app/ledger`

- 收入/支出、类别、备注、标签、时间、店铺和预算关联，多维筛选与统计分析。
- 金额采用最小货币单位整数；外币手填汇率，并保存历史人民币折算值。
- 预算按期间、范围、分类、标签或手动关联匹配，支持最多 8 层预算关系并随流水重算。
- 本人店铺经营账、收入、花费、净收益、预算与归档；图表显示趋势、类别和预算节奏。
- 不接支付、银行余额、转账、退款、结算或实时汇率。

### 10. 生活日记 `/app/diary`

- 日记/随手记、Markdown 编辑/分屏/预览、标签、心情、天气、地点、封面与私有图片。
- 月历、日期/类型/关键词/标签筛选、时间线、往年今日与写作模板。
- 当前账号/标签页草稿、历史快照、冲突保留输入，不静默覆盖。
- 软删除、30 天回收站恢复、历史版本载入和 Markdown 导出。
- 图片校验、去 EXIF/GPS 转 WebP；正文与图片受访问控制，但不是端到端加密；导出不含离线图片包。

### 11. AI 助手 `/app/assistant`

- 多配置组、模型发现/测试/切换，兼容 Responses 与 Chat Completions；Key 按账号服务端加密保存。
- 多对话、历史、重命名、归档、回收站、停止本轮与个人记录管理。
- SSE 文字流、工具进度、多步骤计划、来源/覆盖范围和持久化事件续读。
- 按问题与追问线索选择模块、发现具体工具；同时最多两个业务模块，另含综合控制模块，首轮最多加载 9 项工具。
- 明确委托的个人白名单操作直接保存并返回真实回执；支持单项与最多 10 个不同记录的整组补偿撤销。
- 组织/共享、权限、课表规则、结构删除及通用设备指令先准备待确认内容，确认后再复核权限与版本。
- 账本记账只是本地数据管理，符合工具白名单可直接保存；不把所有金额记录一律说成需要二次确认。
- 单 Agent 工具调用架构，没有多 Agent 协作、全网自主搜索或自动读取电脑文件。

### 12. 设备与机器人 `/app/devices`

- 六位码配对、当前设备连接会话授权、应用管理、实际状态/能力/电池字段。
- 7 种基础运动、三档幅度、已确认中心角、17 种屏幕场景与互动预设。
- 拍照、短录音、手动转写、私有播放、实时摄像头、无声 MP4 录像与回看。
- 独立人脸跟踪、位置预览及可选的丢失目标后受控寻找；依赖能力与校准，不识别身份。
- 唤醒、语音对话、连续追问、阶段反馈、手动打断、耗时及资源释放状态。
- 本地音乐/音效随机、分类、点选、换曲、停止与状态，以及提醒和专注播报。
- 是否可用取决于硬件、固件、授权、校准与回执，界面存在或模拟通过不能证明实物验收。

## 使用到的 SDK 能力

基线为 **WatcheRobot Python SDK 0.1.10**，版本和源码指纹见 [SDK 基线](contracts/robot/v1/sdk-baseline.json)。托管应用通过 `ApplicationContext.from_environment()` 获取 Runtime 注入的 `app.robot`；网页、Agent 和 Node 后端不直接持有 SDK。

| SDK 能力 / 接口 | 产品用途 | 条件与边界 |
| --- | --- | --- |
| `ApplicationContext.from_environment()` | 受管上下文和设备通道 | 官方 `app run` 启动，不直接 `python app.py` |
| Runtime 配对/应用管理 | 六位码连接、启动/停止及状态 | 连接、应用就绪、账号授权分别检查 |
| `refresh_device_info()`、`capabilities`、`supports()` | 型号、固件、实际能力与遥测 | 缺失字段显示未上报，不估造电量 |
| `robot.motion.move_to()` / `stop()` | 左右看、抬头、低头、回中、摇摆、点头 | 依赖中心角和权限，不证明实测机械位置 |
| `robot.behavior.play()` | 一次官方开心行为 | 具体动作由固件定义 |
| `robot.expression_runtime.start/update/stop()` | 表情及倾听、思考、说话反馈 | 实物依表达运行时；不绘制任意文字 |
| `robot.microphone.open_pcm()` 及流读取/关闭 | 短录音、唤醒、语音输入 | SDK 采集音频，ASR 另行处理 |
| `robot.audio.play_pcm()` / `stop()` | TTS、提醒、音乐与音效 | 当前交付 24 kHz 单声道 PCM16，等待真实终态 |
| `robot.camera.capture()` | 单次 JPEG 拍照 | 采集不等于视觉语义理解 |
| `robot.recordings.start_host()`、heartbeat/stop/close、`mux_wrec_to_mp4` | 持续取帧、窗口和无声录像 | 需 recording.host.v1；MP4 还需编码组件 |
| `robot.vision.status()`、`robot.face_tracking.open_preview()` / `stop()` | 状态核对、独立跟踪与预览 | 不识别身份或检测学习质量 |
| `robot.inputs.wait()` | 背部/屏幕触摸、滚轮事件采集 | 无完整手势到业务动作配置面板 |
| SDK Job 的 wait/cancel/state | 执行确认、取消和资源交接 | 已提交不等于已完成，未知结果不盲目重放 |

SDK 负责设备；ASR、LLM、TTS 是另接服务。[官方 SDK 上游](https://github.com/orulink-ai/WatcheRobot_python_sdk)可能更新，不能直接代替项目固定基线。

## 系统组成与数据链路

| 部分 | 技术 / 职责 | 默认地址 |
| --- | --- | --- |
| Web | React、TypeScript、Vite、React Router、CSS Modules | `http://127.0.0.1:5180` |
| 业务后端 | Express、TypeScript、认证、业务、Agent、调度 | `http://127.0.0.1:3080` |
| 数据 | Node 内置 SQLite、事务、Zod/共享规则 | 本机数据文件 |
| Agent | OpenAI Agents SDK、受限函数工具、模型网关 | 当前账号模型地址 |
| Connector | Python FastAPI、私有协议、媒体和 worker 桥接 | `http://127.0.0.1:8769` |
| Runtime 与应用 | 官方连接、SDK 注入、执行和生命周期 | Runtime 默认 `http://127.0.0.1:8767` |
| 语音模型电脑（可选） | Ubuntu FunASR + GPT-SoVITS + 网关 | Windows 经 SSH 使用 `http://127.0.0.1:18765` |

```text
网页 / 识别文字 → 当前账号 Agent → 领域服务 → SQLite
                            ↓
                    结果、来源、回执与网页

设备操作 → Express 鉴权 → Connector / Worker
                              ↓
                    Runtime 注入的 app.robot
                              ↓
                         WatcheRobot
```

## 快速启动

### 1. 克隆主分支

Windows CMD 执行（PowerShell 用户可先输入 `cmd`）：

```cmd
git clone --branch main https://github.com/xiaolai06/my_school.git
cd my_school
npm install
start-orulink.cmd -WebOnly
```

需要 Node.js ≥22.5.0。启动器会准备缺少的本地配置、构建共享包并启动前后端。打开 [http://127.0.0.1:5180](http://127.0.0.1:5180)，注册/登录，在“AI 助手 → 设置”填写自己的模型地址、模型 ID 与 API Key，先测试文字问答。已有 `.env` 和数据库不会覆盖。

### 2. 分支说明

| 分支 | 内容与状态 |
| --- | --- |
| [main](https://github.com/xiaolai06/my_school/tree/main) | 校园平台、机器人接入、运行素材与本说明 |
| [yuyin](https://github.com/xiaolai06/my_school/tree/yuyin) | 为后续语音部署代码预留，初始基于 main；专用部署代码尚未上传 |

主分支包含语音客户端接入，**不包含从零部署全部 FunASR / GPT-SoVITS 服务的完整代码、模型权重和参考音频**。后续语音部署说明以 yuyin 分支实际提交内容为准。

## 首次安装与配置

### 机器人依赖

完整机器人链路当前要求 Windows、Python 3.11/3.12 和 SDK 0.1.10；推荐 Python 3.11。已有符合基线的环境直接复用，新环境示例：

```cmd
conda create -n watcherobot python=3.11
conda activate watcherobot
cd 你的my_school目录
python -m pip install "watcherobot==0.1.10"
python -m pip install -e "apps/robot-connector[voice]"
python scripts\prepare-robot-voice.py
```

将示例目录替换为实际位置；跨盘切换可用 `cd /d 完整目录`。唤醒脚本下载固定的本机 KWS/VAD 依赖和模型，不会开启麦克风。需要 MP4 录像时另装 `python -m pip install -e "apps/robot-connector[video]"`。

### 账号、模型与设备配置

1. 在网页注册，取得账号 UUID（设备页或 `/api/auth/me` 的 `data.user.id`）。
2. 根 `.env` 的 `ORULINK_DEVICE_ADMIN_USER_IDS` 填入可信管理员 UUID；不是学号或配对码。
3. 启动器会在首次创建 `.env` 时生成两份不同的机器人服务密钥。手动配置时也须保证 `ORULINK_CONNECTOR_TOKEN` 和 `ORULINK_ROBOT_INGRESS_TOKEN` 为不同的独立随机值。
4. 若找不到 Python，在 `.env` 的 `ORULINK_PYTHON` 填已有机器人环境 `python.exe` 的完整路径。
5. 模型地址、模型 ID、协议和 Key 在网页 AI 助手设置按账号保存；ASR/TTS 另按下文配置。

修改 `.env` 后停止旧服务，再执行 `start-orulink.cmd`。机器人开机且与电脑同 Wi-Fi，进入设备页输入实际六位码，确认校园应用就绪并授权所需能力；动作还需确认运动中心角。SDK 指纹必须符合基线，不通过时核对版本和来源，不绕过检查。

## 手动启动与停止

日常运行在项目目录执行：

```cmd
start-orulink.cmd
```

启动器启动或复用网页、后端、Connector、Runtime 与托管应用，**不建立 SSH 隧道，也不自动开麦**。`-WebOnly` 只启动网页/后端；`-CheckOnly` 只读检查；`-NoBrowser` 不自动打开网页。

需要手动排查时，在项目根目录分别打开 CMD：

```cmd
:: 窗口1：前后端
npm run build -w @orulink/shared
npm run dev
```

```cmd
:: 窗口2：连接服务
conda activate watcherobot
python scripts\run-robot-connector.py
```

```cmd
:: 窗口3：Runtime和托管应用
conda activate watcherobot
watcherobot daemon status
:: Runtime未运行时执行下一条
watcherobot daemon start
watcherobot app run apps/robot-app-managed
```

一键启动与手动启动二选一。不要直接运行 `python app.py`，它需要 Runtime 注入上下文和 Connector 启动信息。

停止时先在网页结束监听、摄像头和跟踪，等待释放，再执行 `watcherobot app stop`，最后在各服务窗口按 `Ctrl+C`。重启按后端/网页 → Connector → 托管应用顺序，或再次运行启动器；连接变化后按提示重新授权。已有正常 Runtime 通常不需要重启。

## 语音识别与声音输出部署

### 语音服务分工

Windows 本机使用 **sherpa-onnx 唤醒 + Silero VAD**；现有自部署语音方案使用 **FunASR C++ / ONNX CPU 2pass 识别 + GPT-SoVITS GPU 合成 + 统一网关**。Agent 仍由 Windows 后端调用账号选择的对话模型；若选择云模型，整套系统并非完全离线。

### 方案 A：语音网关在本机

适用于语音网关与本项目后端在同一台电脑，且后端实际能访问 `http://127.0.0.1:8765` 的情况：

1. 按语音部署说明启动本机 ASR、TTS 和网关；如使用 WSL，先确认 Windows 后端能够访问网关端口。
2. 设备页“语音对话 → 识别、声音与连接配置 → 服务选项”选择“自己的模型电脑”。
3. 基础地址填 `http://127.0.0.1:8765`，填写该网关的客户端凭据，选择检查返回的可用音色。
4. 保存网关、检查连接，再保存语音设置，同意收音并主动开启监听。

本机直接连接不需要 Tailscale 或 SSH 隧道。网关必须兼容当前会话语音协议，不能仅启动任意 ASR/TTS HTTP 服务就填同一地址。

### 方案 B：语音网关在另一台 Ubuntu 主机

**Tailscale 用于打通两台电脑的网络，SSH 将远端回环服务转发到本机。**

1. Windows 与 Ubuntu 安装并登录 Tailscale，位于同一 tailnet 或已获共享访问权限。
2. 记录 Ubuntu 的 Tailscale IP，确认 SSH 已启用、账号有访问权限；远端语音网关运行在 `127.0.0.1:8765`。
3. Windows 新开 CMD，将下面 IP 和用户名换成自己的值：

```cmd
set "VOICE_HOST=填写Ubuntu的TailscaleIP"
set "VOICE_USER=填写Ubuntu用户名"
tailscale ping --c 2 --timeout 5s %VOICE_HOST%
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -L 127.0.0.1:18765:127.0.0.1:8765 %VOICE_USER%@%VOICE_HOST%
```

连接后保持窗口打开，无输出通常是正常状态。这是 SSH 加密转发，不是 SSL 证书配置。

4. 网页仍选择“自己的模型电脑”，基础地址填 **`http://127.0.0.1:18765`**，不额外加 `/v1`，填写网关客户端凭据及可用音色，保存并检查后开启监听。

| 场景 | 网页网关地址 | 额外连接 |
| --- | --- | --- |
| 网关与后端同机 | `http://127.0.0.1:8765`（以实际监听端口为准） | 无需隧道 |
| 另一台 Ubuntu 主机 | `http://127.0.0.1:18765` | Tailscale 在线 + SSH 窗口保持打开 |

原部署的 ASR/TTS 分别位于 Ubuntu 回环端口 10095/6006，网关为 8765。服务名为 `orulink-gateway.service`、`orulink-tts.service`，ASR 容器为 `orulink-funasr-asr`；新部署以实际名称为准。Ubuntu 休眠、服务停止或隧道断开都会影响语音。具体安装脚本待 yuyin 分支补充，主分支不声称可以自动从零安装这些服务。

### 其他语音方式与使用限制

- 也可选择页面支持的“已配置 ASR/TTS”，使用云端识别和 Windows 本机声音等适配；Windows TTS 只负责合成声音，不等于本机语音识别。
- 语音网关凭据、LLM Key、网页登录令牌及配对码是不同对象，不能混用。旧“本机兼容 ASR/TTS”框使用另一套 HTTP 协议，不填会话网关地址。
- 网关模式边说边传 PCM，部分识别仅展示，最终整句只提交 Agent 一次；HTTP ASR 模式收完整句再提交。
- 输入为 16 kHz 单声道 PCM16，设备播放为 24 kHz 单声道 PCM16；当前等待 Agent 正常完成及声音准备/校验后播放。
- **半双工**：回答/播报期间暂停收音，结束后继续倾听；支持网页手动打断，不支持边播边听的自动插话。
- 提醒、专注声音及音乐复用已有授权和声音设置；页面前台续期与设备实际回执决定监听、播放和资源释放状态。


## 已知限制与运行注意事项

### 运行与交付

- 完整机器人应用以 Windows 单机为当前基线；Ubuntu 承担语音推理，不代表整个平台已迁往 Ubuntu。
- 设备授权绑定 Runtime 的单设备连接会话，不是永久硬件所有权、多设备集群或无人值守平台。
- 固定 SDK 与指纹是启动条件，固件、Runtime、资源及实物效果仍需单独验收。
- 动作需要已确认中心角，不猜 90°、机械归零或实际角度；摄像头、跟踪和语音可能互斥。
- 当前听说交替，识别、模型、TTS、传输和起播共同影响等待，不承诺固定延迟。
- 模型密钥加密，但日记/账本正文不是端到端加密；备份应保留数据库与相应加密密钥文件。
- 默认回环监听；公网部署需另配 HTTPS、来源、会话和运维，多实例需共享调度锁、限流与事件交付。

### 数据与能力

- 无教务自动同步、成绩考勤、真实支付、实时汇率、全校官方资讯认证和系统手机/桌面推送。
- 路径登记不读取原文件，未实现 PDF/Office 自动解析、OCR、通用上传与向量 RAG。
- 人脸跟踪不识别身份，不推断出勤、心理或学习质量；摄像头不是自动监督系统。
- 信息卡文字保留网页，实物只显示表情；输入事件无完整手势绑定面板。
- 消息送达不等于已读，提醒完成不等于任务完成，命令受理不等于设备执行。
- 结果未知时保留并查询，不盲目重复有硬件副作用的命令。

### 日常运行

- 前后端使用相同主机名，不混用 localhost 与 127.0.0.1，以免刷新 Cookie 失效。
- 服务窗口与隧道保持打开，电脑保持清醒和联网；只开网页不能完成机器人语音链路。
- `npm start` 只启动构建后的后端，不自动托管网页或启动机器人。
- 正常启动不运行 seed、db:reset 或批量演示数据脚本，这些可能改变业务记录。
- 音色模型、参考音频和素材由实际部署者准备并确认可用；音色 ID 不表示仓库附带该模型或所有分发授权。

## 验证与常见问题

### 最小使用验收

1. 网页文字查安排，核对业务与 Agent。
2. 机器人说“你好”，核对转写、文字与实际声音。
3. 创建个人待办，在页面核对，再修改并测试可用撤销。
4. 设置未来提醒，核对站内送达与设备终态。
5. 短时专注开始/暂停/继续，核对剩余时间和反馈。
6. 表情、已校准动作、媒体和跟踪分别做真机能力验收。

### 存活与连接检查

Windows CMD：

```cmd
curl.exe --noproxy "*" http://127.0.0.1:3080/api/auth/health
curl.exe --noproxy "*" http://127.0.0.1:8769/health
curl.exe --noproxy "*" -i http://127.0.0.1:18765/v1/capabilities
```

网关无凭据返回 401 通常说明入口可达且要求认证，保存有效凭据后再检查。健康接口不证明模型推理或实物声音已验收。

| 问题 | 排查与处理 |
| --- | --- |
| 网页打不开 | 查看启动日志、端口和服务窗口，避免重复进程 |
| 连接服务未启动 | 核对 8769、Connector 窗口与两个服务密钥 |
| 无机器人连接 | 开机、同网、当前配对码和 Runtime；应用启动不等于连接 |
| Bootstrap expired or invalid | 先停旧应用，重启 Connector，再启动托管应用 |
| SDK 版本/指纹不匹配 | 核对 0.1.10 安装来源与基线，不升级或绕过检查 |
| 动作不可用 | 检查权限、固件能力、中心角与旧作业终态 |
| 语音连接拒绝/超时 | 检查 Tailscale、SSH、Ubuntu 网关与端口占用 |
| 网关 401 | 核对网关凭据，不能填 LLM Key |
| 有转写无回答 | 核对账号模型、额度、协议及具体错误 |
| 有文字无声音 | 核对 TTS、音色、声音开关、准备状态和播放回执 |
| 开不了监听 | 检查 KWS/VAD、麦克风权限、语音模式和资源占用 |
| 下一句没识别 | 等恢复倾听，检查前台租约，不在播放时尝试自动插话 |
| 提醒未播 | 核对独立开关、会话授权、设备、TTS 和忙碌状态，未知结果不重播 |

### 开发验证

```cmd
npm run docs:check
npm run typecheck
npm run build
npm test
npm run test:e2e:isolated
```

其他按需入口见 [package.json](package.json)：test:assistant、test:personal-records、test:robot:python、test:focus:companion、test:robot:music 和各业务/界面脚本。浏览器脚本可能需要前端服务与本机浏览器路径，移植时按实际环境调整。

机器契约可运行 `python contracts/validate.py`，依赖见 [validation-requirements.txt](contracts/validation-requirements.txt)，建议独立验证环境。`npm run contract:assistant:export` 更新工具快照，仅装配临时内存结构，不读账号库或执行模型/业务。

文档检查、类型检查、构建、模拟测试和真机验收是不同层次，不沿用历史通过数量冒充本次全量验证。

## GitHub 发布记录与应用广场

### 历史推送与版本状态

本地 Git 日志记录，2026-10-26 将校园平台源码和部署说明推送到 `main` 和 `yuyin` 分支，两条分支当时都指向 `2ea6504`。2026-12-01，项目在重建的 [GitHub 仓库 `xiaolai06/my_school`](https://github.com/xiaolai06/my_school) 恢复源码和提交历史。

| 提交日期 | 提交 | 内容 |
| --- | --- | --- |
| 2026-10-26 | `2ea6504` | 提交校园平台源码与部署说明 |
| 2026-10-02 | `87df4f3` | 补齐隔离认证测试，加入目录权限恢复工具 |
| 2026-10-02 | `391efa9` | 修复代码审查发现的 21 项问题 |
| 2026-10-02 | `c168494` | 建立代码基线 |

项目版本号为 `0.1.0`，记录在 [package.json](package.json)。截至 2026-12-01，重建后的仓库尚未创建 [GitHub Release](https://github.com/xiaolai06/my_school/releases) 或版本标签。

### 仓库内容

提交源码、锁文件、配置示例、契约、必要素材、测试和本 README。`.gitignore` 排除 .env、本机数据、密钥、依赖、构建产物、临时结果及工具缓存。`.git`、`.gitignore`、`.gitattributes` 是版本管理所需，不作为无用隐藏文件删除。

本地 .env、数据库、语音模型和 node_modules 可保留运行，但不上传。使用筛选后的 Git 提交，避免拖拽整个含隐藏内容的目录。提交前检查 `git status --short`、`git diff --cached --stat`，不包含真实凭据、账号数据、日志及私有媒体。

UI 素材由 [asset-manifest.json](UI/access/asset-manifest.json)校验后经 `npm run assets` 同步到生成目录，不删除源 WebP 和清单。运行声音/音乐保留；第三方许可与来源见 [素材许可说明](apps/server/src/assets/robot-music/licenses/ATTRIBUTION.md)及其同目录文件。

### 应用广场

GitHub 是源码展示入口，不等于 WatcheRobot 广场已上架。官方上游提供“检查 → 登录 → 发布公开版本 → 提交目录审核”，参见 [分发说明](https://github.com/orulink-ai/WatcheRobot_python_sdk/blob/main/docs/application-marketplace/application-cli-reference.md)和[官方目录](https://huggingface.co/datasets/Orulink/watcherobot-app-store)。

当前托管入口依赖相邻 Connector、启动信息、后端与网页，需整理独立分发包、初始化和配套说明，并在新环境验证；不能只上传 robot-app-managed 就宣称完整平台可安装。发布工具与项目 0.1.10 运行兼容需分别核对。本仓库没有自动发布或审核流程。

演示建议：查安排 → 创建个人待办 → 修改/撤销 → 专注 → 到时播报。录制实物声音与网页结果，视频发布后附正式观看链接；只展示录制环境实际通过的功能。

## 开发结构与接口

| 目录 | 用途 |
| --- | --- |
| [apps/web](apps/web) | 网页与组件 |
| [apps/server](apps/server) | 认证、领域服务、Agent、调度、设备业务 |
| [packages/shared](packages/shared) | schema、DTO、时间/金额/任务规则 |
| [apps/robot-connector](apps/robot-connector) | Python 桥接、SDK、媒体、语音 worker |
| [apps/robot-app-managed](apps/robot-app-managed) | 正式 Runtime 托管入口 |
| [contracts](contracts) | 协议、SDK 基线、合成样例、工具快照 |
| [scripts](scripts) | 启动、素材、验证及契约维护 |
| [UI/access](UI/access) | 正式视觉素材与清单 |

前端经统一 HTTP 客户端访问后端；routes 处理身份与参数，service 执行业务权限，repository/SQLite 处理事务。更新用 expectedVersion 检查冲突，主要写入入口用稳定 Idempotency-Key 防重复，具体范围以各路由为准。

### API 查阅入口

| 范围 | 源码 |
| --- | --- |
| 认证 /api/auth | [auth.routes.ts](apps/server/src/modules/auth/auth.routes.ts) |
| 课程、项目、任务、联系人 | [academics/routes.ts](apps/server/src/modules/academics/routes.ts) |
| 社团、成员、活动、公告 | [organizations/routes.ts](apps/server/src/modules/organizations/routes.ts) |
| 日历 | [calendar/routes.ts](apps/server/src/modules/calendar/routes.ts) |
| 资料、成果 | [resources/routes.ts](apps/server/src/modules/resources/routes.ts) |
| 账本 | [ledger/routes.ts](apps/server/src/modules/ledger/routes.ts) |
| 日记 | [journal/routes.ts](apps/server/src/modules/journal/routes.ts) |
| 助手、工具、轮次、事件 | [assistant/routes.ts](apps/server/src/modules/assistant/routes.ts) |
| 校园消息、提醒、学习 | [campus/routes.ts](apps/server/src/modules/campus/routes.ts) |
| 设备及服务间链路 | [devices/routes.ts](apps/server/src/modules/devices/routes.ts) |

挂载以 [app.ts](apps/server/src/app.ts)为准，字段与约束查 shared 和 service。[OpenAPI 契约](contracts/api/v1/openapi.json)保留规划及旧实施标记，不能把全部路径视为已挂载。[工具快照](contracts/assistant/v1/tools.registered.json)是注册目录，账号实际可用范围查认证后的 tools/capabilities 接口。

维护时更新本 README，不重新生成历史分散说明。契约同步和自动化验证脚本继续保留。
