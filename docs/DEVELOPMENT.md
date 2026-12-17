# GPT Kit 开发与验证

GPT Kit 在 Windows DSH 中注册 `chatgpt-plan`，把已核验的本机用户对话转换为 Responses 流。账号、模型目录和偏好由插件管理，工作区、会话、工具及重试由宿主管理。

## 代码入口

- `cordis.patch.yml` 加载 `src/index.js`。后端依赖 `llm`、`credentials`、`connection`、`sessions`，通过 `registerAdapter` 注册提供方，按需读取附件服务。`src/models.js` 提供目录。
- `src/origin.js` 核验回环地址、owner 身份、入队事件和生成请求的宿主组件。`src/origin-ledger.js` 用会话记录关联本人输入和实际推理。直接调用适配器不获得发送权限。
- `src/request.js` 负责请求顺序、工具和缓存键，`src/responses.js` 解析流并处理错误。`src/transport.js` 负责传输，`src/accounts.js`、`src/local-settings.js` 通过宿主凭据服务读写状态。
- `src/client.js` 注册设置与输入区插槽，访问 `src/settings-api.js`。客户端依赖 settings、slots 和 locale，按需注入 `modelDirectories`。DSH 0.3 的模块图中已没有 `dsh-client-runtime`，插件也没有直接引用它。

## 宿主契约

Windows 基线为 `0.2.2-rc.5` 和 `0.3.0-rc.2`。下表省略 `@deepseek-ai/` 前缀。

| 宿主包 | 用途与兼容处理 |
| --- | --- |
| dsh-agent-loop | 以 `AgentLoop` 核对普通推理的调用来源，跟踪入队和 pre-step |
| dsh-command-compact | 用 `apply` 核对手动压缩命令 |
| dsh-compaction-basic | 用 `BasicCompactionEngine` 核对摘要来源 |
| dsh-credentials | `credentialKey` 构造账号、安装标识和设置键 |
| dsh-llm | `LlmAdapter`、`LlmError`、`attributionHeaders`、`isAgentLoopRequest`、`isContextWindowExceededError` |
| dsh-session、dsh-session-store | 优先使用旧版 session 的 `appendPluginRecord`。缺少该导出时从新版 store 加载，写入宿主自己的会话实例 |
| dsh-session-title-first-prompt-llm | 用 `apply` 核对首条消息标题来源 |
| dsh-session-title-all-prompts-llm | 用 `apply` 核对全会话标题来源 |
| cordis、schemastery | Cordis 4.1 / 4.2 的 `symbols` 和服务注入，Schemastery 3.19 / 3.20 的配置 schema |

DSH 的 app-boot 会检查 DSH peer，包括 npm 标为可选的项。DSH peer 使用 `*`，宿主版本号本身不会阻止 profile 加载。宿主负责解析这些包，以保持类、函数和会话实例的身份一致。插件按实际 API 选择兼容路径，上述 Windows 版本是验证基线。

新版 `connection.admit()` 访问独立的 `connection.authentication` 服务。检测到服务时，在注入它的作用域注册入站监听。旧版连接服务自行认证。两个分支均要求 owner 并验证本机地址。认证服务不可用且入站校验失败时，继续交给 DSH 处理请求，本次请求不会获得订阅调用权限。

## 复测

在独立源码副本根目录运行，使用 Node.js 22.19.0 或更高版本。项目直接加载 ESM 和客户端脚本，没有编译步骤。`npm ci` 会替换当前目录的 node_modules，避免在运行中的开发链接上执行。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm pack --dry-run --ignore-scripts
```

`test/host-compatibility.test.js` 模拟两代模块和服务，检查来源记录只允许本机 owner 创建。缺少认证服务的用例覆盖本机连接校验失败、无 owner 记录及订阅流拒绝。完整测试还覆盖目录恢复、缓存、附件、流式响应、重试和账号隔离。

Windows 下可额外用已安装的 DSH 0.3 Desktop 后端测试。将安装目录换成本机包含 `DeepSeek Harness.exe` 和 `resources/app.asar` 的目录。

```powershell
$install = 'C:\Apps\DSH'
node scripts/host-smoke.mjs $install
node scripts/host-smoke.mjs $install --link
```

两种模式都在 `node_modules/.gpt-smoke-*` 创建独立目录、profile、凭据文件和会话。默认复制运行文件，`--link` 使用指向临时源码副本的目录联接。脚本以 Node 模式启动安装包内置 CLI，只监听回环随机端口，结束时关闭测试进程并解除测试联接。诊断资料留在临时目录，重装依赖前按需保留。

测试使用真实模块图、设置空状态、模型目录、会话 RPC、来源记录和重试。仅在临时 profile 加载 `scripts/host-fixture.mjs`，用合成账号和模拟目录、Responses 传输，不需要授权或 API 密钥。检查普通流、503 和断流各重试一次、429 不重试、重试输入与工具顺序及缓存键、首条消息标题独立缓存键、手动压缩复用会话键，以及三种直接调用均被拒绝。此脚本使用 0.3 的 `models/catalog` 和客户端模块图接口，不能用来证明旧版后端或实际界面已验收。
