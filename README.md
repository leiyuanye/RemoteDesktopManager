# RemoteDesktopManager（RDM）

**Windows 运维远程桌面管理工具** —— 基于 Electron 的桌面应用，用于集中管理大量 Windows / Linux 服务器连接，支持本机与共享数据源同步、内嵌远程桌面窗口、腾讯云轻量应用服务器到期时间展示与一键重启。

当前版本：**1.3.6**

## 功能概览

- **连接管理**：增删改查、分组、组内拖拽排序、搜索过滤、批量导入
- **密码与密钥保护**：共享数据使用 `team:` 前缀 AES-256-GCM（PBKDF2 派生密钥）加密，导出使用独立导出密码加密，界面查看密码限时自动隐藏
- **远程连接**：Windows 内置模式通过 `RdpHost.exe`（mstsc ActiveX 控件宿主）将远程桌面窗口叠加跟随在主窗口内显示，失败或外置模式回退原生 `mstsc`；Linux 支持内嵌终端（xterm.js + ssh2）及 Xshell / OpenSSH / 自定义终端
- **数据源**：支持本机文件、局域网/HTTP 共享数据文件、自建数据源服务（`tools/rdm-datasource-server.py`）；切换数据源时密码自动重新加密迁移
- **导入导出**：支持加密导出/导入连接列表
- **腾讯云轻量应用服务器**：
  - 每个连接单独填写实例 ID（`lhins-xxxxxxxx`，可带地域前缀）、地域、SecretId、SecretKey
  - 云凭证随连接数据（共享数据源）一起加密同步，SecretKey 不显示明文
  - 连接列表右侧显示服务器到期时间（30 天内橙色、已过期红色），支持手动刷新
  - 连接详情可一键重启云实例（`lighthouse:RebootInstances`），需先在腾讯云为密钥授权
- **多账号**：本地账号体系，管理员 / 只读权限

## 目录结构

```
.
├─ src/
│  ├─ main/                 # 主进程
│  │  ├─ index.ts           # 入口、窗口、内嵌 RDP 宿主管理
│  │  ├─ ipcHandlers.ts     # IPC 接口
│  │  ├─ store.ts           # 连接数据、数据源（本机/共享）、导入导出
│  │  ├─ crypto.ts          # 密码加密 / 团队共享加密
│  │  ├─ tencentCloud.ts    # 腾讯云轻量应用服务器 API（TC3 签名、到期时间、重启）
│  │  ├─ rdp.ts / rdpActiveXHost.ts / nativeEmbed.ts  # RDP 启动与内嵌
│  │  ├─ ssh.ts / sessionManager.ts                  # SSH 会话
│  │  ├─ accounts.ts / updater.ts                    # 账号、更新
│  ├─ preload/              # contextBridge 桥接
│  └─ renderer/             # 渲染进程（React + Ant Design）
│     ├─ App.tsx
│     ├─ components/        # 连接树、编辑表单、布局、设置等
│     ├─ utils/             # 分组、排序、到期时间格式化、地域列表
│     └─ styles/global.css
├─ tools/
│  └─ rdm-datasource-server.py   # 共享数据源自建 HTTP 服务
├─ rdp-host/                # Windows 内嵌 RDP ActiveX 宿主（C#）
├─ resources/               # 应用图标
├─ electron-builder.yml     # 打包配置（NSIS 安装包 + 便携版）
├─ electron.vite.config.ts
└─ package.json
```

## 开发与构建

环境：Node.js 18+、Windows（内嵌 RDP 宿主依赖 Windows）。

```bash
npm install
npm run dev        # 开发模式
npm run build      # 仅编译
npm run dist       # 编译并打包（release/ 下生成安装包与便携版）
```

> 如网络代理导致 electron-builder 下载失败，可设置 `no_proxy=*` 并使用本地缓存。

### RDP ActiveX 宿主编译

内置 Windows 远程桌面依赖 `rdp-host/` 下的 C# 程序（目标框架 `.NET Framework 4.8`）。打包发布前需先编译 Release 产物，否则 `npm run dev` 内置模式会因找不到 `RdpHost.exe` 自动回退外置 `mstsc`：

```bash
dotnet build rdp-host/RdpHost.csproj -c Release
```

也可使用 Visual Studio 的 MSBuild 编译（需安装 .NET Framework 4.8 Developer Pack 及 Windows Desktop 工作负载）。

### 本地私有构建配置（可选）

仓库默认不包含任何内部服务器地址、Token 或默认密码。如需在编译时内置团队自己的默认配置，请在仓库根目录创建 `rdm.config.json`（已加入 `.gitignore`，**切勿提交**），可参考 `rdm.config.example.json`：

| 字段 | 说明 |
|---|---|
| `sharedDataUrl` | 默认共享数据文件地址（可带 token 参数）；留空则新装默认使用本机模式 |
| `defaultConnectionPassword` | 全局默认连接密码；留空则不预设 |
| `teamKey` | 共享数据 `team:` 密文的内置对称密钥。开源构建使用公开占位口令，生产团队务必修改且全团队保持一致 |
| `updateBaseUrl` | 自建更新服务根地址（需含 `version.json`），留空则关闭在线检查更新 |
| `updateToken` | 更新服务访问令牌，仅附加到与 `updateBaseUrl` 同源的请求上 |

主进程与渲染进程通过 `src/shared/defaults.ts` 读取上述注入值。

## 腾讯云配置说明

1. 在腾讯云 CAM 创建子账号密钥，授予最小权限：
   ```json
   {
     "version": "2.0",
     "statement": [
       {
         "effect": "allow",
         "action": [
           "lighthouse:DescribeInstances",
           "lighthouse:RebootInstances"
         ],
         "resource": ["*"]
       }
     ]
   }
   ```
2. 在「编辑连接」中填写该连接的实例 ID、地域、SecretId、SecretKey。
3. 保存后连接列表右侧自动显示到期时间，连接详情中可执行「重启服务器」。
4. SecretKey 随连接数据加密保存；共享数据源模式下其他电脑同步后可直接使用，不会显示明文。

## 共享数据源服务

`tools/rdm-datasource-server.py` 为单文件 HTTP 服务，支持 GET / PUT 读写 JSON 数据文件，用于团队共享连接数据。

```bash
python tools/rdm-datasource-server.py
```

按脚本内说明配置端口、数据目录与访问 token 后，在软件的数据源设置中填入对应 URL 即可。

## 参与贡献

欢迎提交 Issue 与 Pull Request 参与维护。提交代码前请：

1. 不要提交 `rdm.config.json` 或任何包含真实服务器地址、Token、密码、SecretKey 的配置与截图。
2. 通过类型检查：
   ```bash
   npx tsc --noEmit -p tsconfig.node.json
   npx tsc --noEmit -p tsconfig.web.json
   ```
