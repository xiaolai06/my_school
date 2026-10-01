# ORULINK robot-connector

已创建的 Python 本机连接服务基础。使用现有 watcherobot Conda 环境，不属于 npm workspace。

## 当前实现

- `/health`：连接服务自身健康信息，明确 phase=scaffold、hardware_ready=false。
- `/internal/status`：独立 Bearer 凭证保护；未配置凭证返回 503。当前 Runtime 为 not_checked、应用为 not_connected、机器人为 unknown，integration_ready=false。
- 监听地址仅允许 127.0.0.1 / ::1；未添加公开 CORS 或管理文档。

Runtime 发现、配对、应用监督、worker 通道、DeviceGrant 和硬件指令尚未接入。健康响应不能当作机器人已在线。

## 开发启动

本机已有 FastAPI 0.142.2、Uvicorn 0.54.0，当前没有额外安装依赖。

在 `D:\desktop\ORULINK\apps\robot-connector` 的 PowerShell 中：

```powershell
$env:PYTHONPATH = Join-Path (Get-Location) 'src'
& 'C:\Users\win11\anaconda3\envs\watcherobot\python.exe' -m orulink_connector
```

默认端口 8769。私有接口需要在启动前通过进程环境提供独立的 ORULINK_CONNECTOR_TOKEN（至少 32 字符），只在后端/本机配置保管。本项目不会自动加载 .env；不使用 Web 的 VITE 变量存凭证。后续分发可按 pyproject.toml 安装，当前无需为了启动修改已有 Conda 环境。

当前未启动此服务，未检查真实 Runtime 或设备。开发边界与下一步见根目录 `docs/CURRENT_STATUS.md`。
