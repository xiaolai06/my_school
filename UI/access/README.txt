# ORULINK Web 图片资源 v1

本包包含 4 张校园背景、7 张同机型机器人正式 WebP，以及 3 张独立 Master 参考。

把 `campus/`、`robot/` 复制到 React 项目的 `public/orulink/`，即可使用 `assets.ts` 中的 URL。`design/` 供设计参考，无需上线。

查看 `ORULINK-assets-guide.html` 获取全部 14 页分析、逐页复用说明、独立资源预览及 HTML/CSS 叠层示例。`asset-manifest.json` 记录准确尺寸、alpha、字节数、SHA-256、页面对应及裁切定位；`orulink-assets.css` 提供分场景示例。

| 文件 | 原生尺寸 | 透明 | 用途 |
|---|---:|---|---|
| `campus/app-header-campus.webp` | 2172×724 | 不透明 | 业务页顶部：远景、低细节、低对比，左标题留白，紧凑钟楼景观带 |
| `campus/sidebar-campus-footer.webp` | 1536×1024 | 透明 | 登录后侧栏底部：透明渐隐的浅淡校园装饰 |
| `campus/dashboard-hero-campus.webp` | 2222×708 | 不透明 | 工作台Hero：开阔校园广场，左标题留白，中部机器人空间 |
| `campus/auth-campus.webp` | 1469×1071 | 不透明 | 认证页：有纵深的校园场景，共用横幅与竖向营销面板 |
| `robot/robot-dashboard.webp` | 1145×1374 | 透明 | 工作台：轻微3/4角度、开心、自然陪伴 |
| `robot/robot-assistant.webp` | 1254×1254 | 透明 | AI助手：倾头欢迎、交流感 |
| `robot/robot-device.webp` | 1422×1106 | 透明 | 设备绑定与设备小卡：3/4产品展示、结构清晰 |
| `robot/robot-auth.webp` | 1145×1374 | 透明 | 认证页：安静温和的欢迎姿态 |
| `robot/robot-listening.webp` | 1254×1254 | 透明 | 聆听：专注眼睛与屏内监听符号 |
| `robot/robot-thinking.webp` | 1254×1254 | 透明 | 处理：屏内三点提示 |
| `robot/robot-speaking.webp` | 1254×1254 | 透明 | 回复：屏内声音竖条 |

各场景独立构图与姿态；统一范围是校园建筑语言与机器人机型。所有图均从完整参考重新生成，未将 UI 截图裁成正式资源。文字、Logo字标、按钮、卡片、表单、外部对话气泡、日历等由 React/CSS 实现；不含业务内容照片或缩略图。

实际像素尺寸与最初建议不同。本包保留原生像素，无强制统一画布、无拉伸或放大；认证背景为 1469×1071。顶部图在约 11:1 容器使用 `object-position: 50% 84%`；更扁容器应增高以保留钟楼。三个语音状态均为1254×1254，底足基线差1px以内，可共用contain容器。

7 张机器人和 Sidebar 均带真实 alpha；少量极微弱alpha残留详见 QA。11 张核心 WebP 均无损保留原生RGBA；已检查主体完整、透明、安全边距与裁切几何。示例布局仍需结合实际React项目的容器尺寸调整，本包未在用户项目中执行集成。

具体制作规范与英文生产提示词见 `production-brief.json`，转换和透明检查细节见 `qa-report.json`。
