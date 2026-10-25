# Windows PowerShell 5.1 compatible. This script is saved with a UTF-8 BOM.
[CmdletBinding()]
param(
    [switch]$WebOnly,
    [switch]$NoBrowser,
    [switch]$CheckOnly,
    [ValidateSet('server', 'web', 'connector', 'robot')][string]$Service,
    [string]$PythonPath
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LauncherPath = $PSCommandPath
$ConfigScript = Join-Path $PSScriptRoot 'launcher-config.mjs'
Set-Location -LiteralPath $ProjectRoot
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONUTF8 = '1'
$env:PYTHONUNBUFFERED = '1'

function Invoke-Checked([string]$Program, [string[]]$Arguments) {
    if ($ServiceOutputLog) { & $Program @Arguments | Tee-Object -FilePath $ServiceOutputLog -Append }
    else { & $Program @Arguments }
    if ($LASTEXITCODE -ne 0) { throw "命令执行失败（退出码 $LASTEXITCODE），请查看上方日志。" }
}

function Read-Config {
    $arguments = @($ConfigScript)
    if ($WebOnly -or $Service -in @('server', 'web')) { $arguments += '--web-only' }
    $json = & node @arguments
    if ($LASTEXITCODE -ne 0) { throw '启动配置检查失败，请按上方提示修改根目录 .env。' }
    return ($json | ConvertFrom-Json)
}

function Read-Json([string]$Url) {
    $response = $null
    $reader = $null
    try {
        $request = [System.Net.HttpWebRequest]::Create($Url)
        $request.Proxy = $null
        $request.Timeout = 2000
        $request.ReadWriteTimeout = 2000
        $request.AllowAutoRedirect = $false
        $response = $request.GetResponse()
        $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
        return ($reader.ReadToEnd() | ConvertFrom-Json)
    } catch { return $null }
    finally { if ($reader) { $reader.Dispose() }; if ($response) { $response.Dispose() } }
}

function Test-Listening([string]$Url) {
    $uri = [uri]$Url
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $pending = $client.ConnectAsync($uri.DnsSafeHost, $uri.Port)
        if (-not $pending.Wait(700)) { return $false }
        return $client.Connected
    } catch { return $false }
    finally { $client.Dispose() }
}

function Test-Ready([string]$Kind, [string]$Url) {
    switch ($Kind) {
        'server' {
            $status = Read-Json "$Url/api/auth/health"
            return ($status.data.status -eq 'ok' -and $status.data.database -eq 'ready' -and $status.data.version -eq '0.1.0')
        }
        'connector' {
            $status = Read-Json "$Url/health"
            return ($status.data.status -eq 'ok' -and $status.data.phase -eq 'integrated' -and $status.data.version -eq '0.2.0')
        }
        'web' {
            # Vite's project HTML identifies the app, rather than accepting any occupied port.
            $response = $null
            $reader = $null
            try {
                $request = [System.Net.HttpWebRequest]::Create("$Url/")
                $request.Proxy = $null
                $request.Timeout = 2000
                $request.ReadWriteTimeout = 2000
                $request.AllowAutoRedirect = $false
                $response = $request.GetResponse()
                $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
                $html = $reader.ReadToEnd()
                return ($html -match '/@vite/client' -and $html -match '拾光校园|ORULINK')
            } catch { return $false }
            finally { if ($reader) { $reader.Dispose() }; if ($response) { $response.Dispose() } }
        }
    }
    return $false
}

function Find-RobotPython {
    $candidates = @($PythonPath, $Config.python, (Join-Path $ProjectRoot '.venv\Scripts\python.exe'),
        (Join-Path $env:USERPROFILE 'anaconda3\envs\watcherobot\python.exe'),
        (Join-Path $env:USERPROFILE 'miniconda3\envs\watcherobot\python.exe'))
    $command = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($command -and $command.Source -notlike '*\WindowsApps\*') { $candidates += $command.Source }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return (Resolve-Path -LiteralPath $candidate).Path }
        if ($candidate -and $candidate -in @($PythonPath, $Config.python)) { throw '指定的机器人 Python 路径不存在。' }
    }
    throw '未找到机器人 Python。请在 .env 设置 ORULINK_PYTHON=你的 watcherobot 环境 python.exe 完整路径。'
}

function Read-ConnectorStatus {
    $json = & node $ConfigScript '--connector-status'
    if ($LASTEXITCODE -ne 0) { throw '本机连接服务状态检查失败。' }
    return ($json | ConvertFrom-Json)
}

function Open-Service([string]$Kind) {
    # Fixed service selectors and separately quoted file paths; no generated shell commands.
    $arguments = '-NoLogo -NoProfile -NoExit -ExecutionPolicy Bypass -File "{0}" -Service {1}' -f $LauncherPath, $Kind
    if ($RobotPython) { $arguments += ' -PythonPath "{0}"' -f $RobotPython }
    $window = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -WorkingDirectory $ProjectRoot -WindowStyle Normal -PassThru
    Write-Host "已打开 $Kind 终端（窗口进程 $($window.Id)）。"
}

function Ensure-Service([string]$Kind, [string]$Url) {
    if (Test-Listening $Url) {
        if (-not (Test-Ready $Kind $Url)) { throw "$Url 已被占用，且未通过 $Kind 身份/健康检查。请检查原终端。" }
        Write-Host "复用正在运行的 $Kind：$Url" -ForegroundColor Green
        return
    }
    Open-Service $Kind
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline) {
        if (Test-Ready $Kind $Url) {
            Write-Host "$Kind 已就绪：$Url" -ForegroundColor Green
            return
        }
        Start-Sleep -Milliseconds 700
    }
    throw "$Kind 在 60 秒内未就绪。请查看对应终端日志；已启动的窗口保留，可修正后再次双击。"
}

function Ensure-RobotApp {
    $runtime = Read-Json "$($Config.runtimeUrl)/daemon/status"
    if (-not $runtime) {
        if (Test-Listening $Config.runtimeUrl) { throw 'Runtime 地址已占用，但未返回官方状态。' }
        if ($Config.runtimeUrl -ne 'http://127.0.0.1:8767') { throw '自定义 Runtime 地址请先通过官方 CLI 启动对应实例。' }
        Write-Host '启动官方 Runtime…'
        Invoke-Checked $WatcherCli @('daemon', 'start')
        $deadline = (Get-Date).AddSeconds(20)
        do {
            $runtime = Read-Json "$($Config.runtimeUrl)/daemon/status"
            if ($runtime) { break }
            Start-Sleep -Milliseconds 500
        } while ((Get-Date) -lt $deadline)
    }
    if (-not $runtime -or $runtime.runtime.sdk_version -ne '0.1.10' -or $runtime.runtime.instance_group -ne 'default' -or
        $runtime.runtime.management_protocol -ne 1 -or $runtime.runtime.application_protocol -ne 1) {
        throw '官方 Runtime 未就绪或版本/实例与项目 SDK 基线不一致。'
    }
    $application = $runtime.application
    if ($application.process_id -or $application.state -in @('running', 'starting', 'stopping')) {
        if ($application.current_app -ne 'local.orulink.campus.worker') { throw 'Runtime 中已有其他应用运行，请先在原终端停止该应用。' }
        Write-Host '校园托管应用已有进程，检查连接状态…'
    } else { Open-Service 'robot' }
    $deadline = (Get-Date).AddSeconds(30)
    do {
        $snapshot = Read-ConnectorStatus
        if ($snapshot.application.state -eq 'ready') {
            Write-Host '机器人托管应用已就绪。' -ForegroundColor Green
            return
        }
        $runtime = Read-Json "$($Config.runtimeUrl)/daemon/status"
        if ($runtime.application.current_app -eq 'local.orulink.campus.worker' -and $runtime.application.state -eq 'running' -and
            $snapshot.robot.state -ne 'connected') {
            Write-Host '校园应用正在运行；机器人未连接，请开机并在网页设备页配对。' -ForegroundColor Yellow
            return
        }
        Start-Sleep -Milliseconds 800
    } while ((Get-Date) -lt $deadline)
    throw '校园应用未确认就绪，请查看 robot 终端以及网页设备状态。'
}

function Main {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw '请先安装 Node.js 22.5 或以上版本（包含 npm），然后重新双击启动。'
    }
    $nodeVersion = & node --version
    if ($LASTEXITCODE -ne 0 -or [version]($nodeVersion.TrimStart('v')) -lt [version]'22.5.0') {
        throw 'Node.js 版本需要 22.5 或以上。'
    }
    if ($Service) {
        $Host.UI.RawUI.WindowTitle = "ORULINK - $Service"
        $script:Config = Read-Config
        switch ($Service) {
            'server' { Invoke-Checked 'npm.cmd' @('run', 'dev:server') }
            'web' {
                # PORT here belongs to Vite, not the backend's .env PORT.
                $env:PORT = [string]$Config.webPort
                $env:VITE_API_BASE_URL = $Config.apiUrl
                Invoke-Checked 'npm.cmd' @('run', 'dev:web')
            }
            'connector' {
                $script:RobotPython = Find-RobotPython
                Invoke-Checked $RobotPython @((Join-Path $PSScriptRoot 'run-robot-connector.py'))
            }
            'robot' {
                $script:RobotPython = Find-RobotPython
                $cli = Join-Path (Split-Path -Parent $RobotPython) 'Scripts\watcherobot.exe'
                # Explicitly preserve custom bootstrap location for the Runtime-managed worker.
                $env:ORULINK_WORKER_BOOTSTRAP = $Config.bootstrapPath
                Invoke-Checked $cli @('app', 'run', (Join-Path $ProjectRoot 'apps\robot-app-managed'))
            }
        }
        return
    }
    if ($WebOnly) { Write-Host 'ORULINK 一键启动：网页（不启动隧道）' -ForegroundColor Cyan }
    else { Write-Host 'ORULINK 一键启动：网页 + 本机机器人（不启动隧道）' -ForegroundColor Cyan }
    if ($CheckOnly) {
        if (-not (Test-Path 'node_modules\dotenv\package.json')) { throw '依赖尚未准备，请先正常双击启动。' }
    } else {
        # Verify installed workspaces, repairing only when dependencies are absent/outdated.
        if (Test-Path 'node_modules\dotenv\package.json') {
            & npm.cmd ls --depth=0 --silent *> $null
            $dependenciesReady = $LASTEXITCODE -eq 0
        } else { $dependenciesReady = $false }
        if (-not $dependenciesReady) {
            Write-Host '准备项目依赖…'
            Invoke-Checked 'npm.cmd' @('install', '--no-audit', '--no-fund')
        }
        if (-not (Test-Path '.env')) {
            Write-Host '首次启动：创建本机 .env 和独立机器人服务密钥。'
            $initArgs = @($ConfigScript, '--init')
            if ($WebOnly) { $initArgs += '--web-only' }
            $null = & node @initArgs
            if ($LASTEXITCODE -ne 0) { throw '首次配置准备失败。' }
        }
    }
    $script:Config = Read-Config
    $script:RobotPython = $null
    if (-not $WebOnly) {
        $script:RobotPython = Find-RobotPython
        Write-Host "机器人 Python：$RobotPython"
        $probeArgs = @((Join-Path $PSScriptRoot 'check-launcher-python.py'))
        if ($Config.mode -eq 'real') { $probeArgs += '--real' }
        Invoke-Checked $RobotPython $probeArgs
        $script:WatcherCli = Join-Path (Split-Path -Parent $RobotPython) 'Scripts\watcherobot.exe'
        if ($Config.mode -eq 'real' -and -not (Test-Path -LiteralPath $WatcherCli)) { throw '机器人 Python 环境中未找到 Scripts\watcherobot.exe。' }
        if (-not $Config.adminConfigured) { Write-Host '首次配置还需在 .env 填写设备管理员 UUID；已有账号与授权保持原样。' -ForegroundColor Yellow }
    }
    if ($CheckOnly) { Write-Host '环境与启动配置检查通过；未启动任何服务。' -ForegroundColor Green; return }
    # Reject unrelated occupied ports before opening any service windows.
    $services = @(@('server', $Config.backendUrl), @('web', $Config.webUrl))
    if (-not $WebOnly) { $services += ,@('connector', $Config.connectorUrl) }
    foreach ($item in $services) {
        if ((Test-Listening $item[1]) -and -not (Test-Ready $item[0] $item[1])) { throw "$($item[1]) 被其他服务占用，请先检查原窗口。" }
    }
    Write-Host '更新共享代码…'
    Invoke-Checked 'npm.cmd' @('run', 'build', '-w', '@orulink/shared')
    Ensure-Service 'server' $Config.backendUrl
    Ensure-Service 'web' $Config.webUrl
    if (-not $WebOnly) {
        Ensure-Service 'connector' $Config.connectorUrl
        $null = Read-ConnectorStatus
        if ($Config.mode -eq 'real') { Ensure-RobotApp }
        else { Write-Host '当前为 simulated 模式，仅启动模拟连接服务。' -ForegroundColor Yellow }
    }
    if (-not $NoBrowser) { Start-Process $Config.webUrl }
    Write-Host "启动完成。网页：$($Config.webUrl)" -ForegroundColor Green
    Write-Host '运行终端请保持打开。停止时先在网页关闭监听/摄像头/跟踪，再停止校园应用，最后在各服务终端按 Ctrl+C。'
}

$launcherMutex = $null
$ownsMutex = $false
$transcribing = $false
try {
    if ($Service) {
        $logDirectory = Join-Path $ProjectRoot '.data\launcher'
        $null = New-Item -ItemType Directory -Path $logDirectory -Force
        $logFile = Join-Path $logDirectory ("{0}-{1}-{2}.log" -f $Service, (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID)
        $script:ServiceOutputLog = "$logFile.output.txt"
        $null = Start-Transcript -LiteralPath $logFile
        $transcribing = $true
        Write-Host "运行日志：$logFile"
    }
    if (-not $Service) {
        $hasher = [System.Security.Cryptography.SHA256]::Create()
        try { $key = [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($ProjectRoot.ToLowerInvariant()))).Replace('-', '') }
        finally { $hasher.Dispose() }
        $launcherMutex = New-Object System.Threading.Mutex($false, "Local\ORULINK-Launcher-$key")
        try { $ownsMutex = $launcherMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
        if (-not $ownsMutex) { Write-Host '另一个启动窗口正在准备，请等待它完成。'; exit 0 }
    }
    Main
} catch {
    Write-Host "启动失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host "启动说明：$(Join-Path $ProjectRoot 'README.md')"
    if (-not $Service) { exit 1 }
    # With -NoExit the service terminal remains available to inspect failures.
} finally {
    if ($transcribing) { $null = Stop-Transcript }
    if ($ownsMutex) { $launcherMutex.ReleaseMutex() }
    if ($launcherMutex) { $launcherMutex.Dispose() }
}
