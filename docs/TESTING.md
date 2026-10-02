# 认证测试与目录权限恢复

## 1. 自动化测试

从仓库根目录运行：

```powershell
npm test
npm run test:coverage
npm run test:e2e:isolated
npm run test:contract
npm run typecheck
npm run build
```

- `npm test`：Node 内置测试 runner，自动构建 shared；无需先启动服务。
- `test:coverage`：同一批测试，使用 Node 原生覆盖率报告。当前本机验证版本是 Node 24.19.0。
- `test:e2e:isolated`：自动打开内存 SQLite、监听随机回环端口，使用真实 HTTP 跑认证流程；结束时关闭服务和数据库。无需更改 `.env` 或提高开发服务限流。
- 原 `test:e2e` 命令仍保留，针对已运行的服务；需要匹配的后端配置，见 [RUN.md](../RUN.md)。

### 隔离规则

`apps/server/scripts/test.mjs` 在子进程里清除继承的服务配置，设置测试专用密钥、`NODE_ENV=test`、`DATABASE_FILE=:memory:`。`env.ts` 在测试模式不读取 `.env`。

- 每个 DB / repository / service 用例独占一个内存连接；结束时通过 `t.after` 关闭。
- 仓库与服务实例显式注入依赖，不通过改全局数据库、全局时钟或 ESM mock 隔离。
- repository 使用真实 SQLite、唯一索引、外键和触发器，验证的是实际事务回滚，而不是模拟 SQL 返回值。
- service 分支测试替换慢密码哈希、JWT、随机码和时钟；另有真实 scrypt + JWT 集成测试。生产默认实例仍使用真实实现。
- 时间边界靠实例时钟推进，无需 `sleep` 30 秒或修改系统时间。

### 文件与覆盖范围

| 文件 | 覆盖行为 |
| --- | --- |
| `apps/server/src/db/index.test.ts` | 连接隔离、默认连接重开、提交/回滚、嵌套 SAVEPOINT、跨连接事务、拒绝异步事务、过期清理边界 |
| `apps/server/src/modules/auth/auth.repository.test.ts` | 唯一约束、发码回滚、计数、原子轮换、新令牌插入失败回滚、宽容/重放边界、用户隔离、改密提交条件、改密及会话吊销回滚、外键级联 |
| `apps/server/src/modules/auth/auth.service.test.ts` | 注册冲突翻译、异步竞争、假哈希校验、禁用/待激活账号、凭证检查、重放、幂等登出及存储异常、邮箱/学号冷却、验证码过期/耗尽、改密失败及竞争、真实加密链路 |
| `apps/server/src/lib/*.test.ts` | 原有密码与 JWT 测试 |
| `scripts/e2e-auth.ts` | 真实 HTTP、Cookie、认证包络、限流及轮换 |

本轮实际验证：**99/99 后端测试、31/31 隔离 E2E、契约、类型检查和构建通过**。Node 覆盖率报告中 service 行/分支为 **100% / 95.40%**，repository 为 **99.69% / 96%**。这是这些文件的报告，不表示整个项目或硬件系统达到同等覆盖率。

E2E 的两个安全断言已加固：

- 仅凭 `/me` 成功不能证明 refresh 会话未被吊销；必须携带胜出请求的新 refresh Cookie 再刷新成功。
- XFF 探测须恰好达到登录配额，不能把通用限流的 429 当作防伪造成功。

## 2. robot-app 权限问题

当前终端对 `apps/robot-app` 的目录列表和 ACL 均返回 Access denied，`icacls /inheritance:e` 与 `takeown /f` 也被拒绝；当前进程没有管理员权限。因此**不能确认它是空目录，也没有删除、重建、重新 app init 或运行硬件示例**。

修复工具：`scripts/repair-robot-app-permissions.ps1`。默认只检查。

普通 PowerShell 可先预演：

```powershell
Set-Location -LiteralPath 'D:\desktop\ORULINK'
.\scripts\repair-robot-app-permissions.ps1
.\scripts\repair-robot-app-permissions.ps1 -Repair -TakeOwnership -WhatIf
```

**以管理员身份打开 PowerShell**，确认路径后执行：

```powershell
Set-Location -LiteralPath 'D:\desktop\ORULINK'
.\scripts\repair-robot-app-permissions.ps1 -Repair -TakeOwnership
Get-ChildItem -LiteralPath .\apps\robot-app -Force
```

脚本的边界：

- 固定处理仓库内 `apps/robot-app`，拒绝非目录和 reparse point。
- 无管理员权限时，实际修复直接拒绝，不能把失败当作已修复。
- 能读原 ACL 就先保存，修改前后证据位于 `tmp/robot-app-permissions/<时间>/`。
- 原 ACL 不可读时必须显式指定 `-TakeOwnership`；记录“原快照不可获得”。**这种情况下不能保证恢复原 ACL**，请先评估目录原权限用途。
- 仅恢复该目录从 `apps` 父目录继承的 ACL；不使用 `/T`、递归夺权、Everyone 完全控制授权，也不触碰目录内容。
- 修改后验证目录可列出；子项若仍被拒绝，需要逐项检查，工具不会擅自批量重置它们。

本轮已验证 PowerShell 语法、默认检查、`-WhatIf` 预演和非管理员保护。管理员修复路径尚未实际执行。恢复访问后再检查真实文件，确认不含凭证/运行数据后再加入 Git；不要因为之前未被跟踪就假设其内容已包含在基线备份中。
