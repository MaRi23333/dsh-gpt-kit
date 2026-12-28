# GPT Kit 开发与验证

GPT Kit 在 Windows DSH 中注册 `chatgpt-plan`，把已核验的本机用户对话转换为 Responses 流。账号、模型目录和偏好由插件管理，工作区、会话、工具及重试由宿主管理。

## 代码入口

- `cordis.patch.yml` 加载 `src/index.js`。后端依赖 `llm`、`credentials`、`connection`、`sessions`，通过 `registerAdapter` 注册提供方，按需读取附件服务。`src/models.js` 负责目录规范化、能力投影、缓存与后台发现，`src/catalog-store.js` 持久化目录快照。
- `src/origin.js` 核验回环地址、owner 身份、入队事件和生成请求的宿主组件。`src/origin-ledger.js` 用会话记录关联本人输入和实际推理。直接调用适配器不获得发送权限。
- `src/request.js` 负责请求顺序、工具和缓存键，`src/responses.js` 解析流并处理错误。`src/transport.js` 负责传输，`src/accounts.js`、`src/local-settings.js`、`src/catalog-store.js` 通过宿主凭据服务读写状态。
- `src/client.js` 注册设置与输入区插槽，访问 `src/settings-api.js`。客户端依赖 settings、slots 和 locale，按需注入 `modelDirectories`。DSH 0.3 的模块图中已没有 `dsh-client-runtime`，插件也没有直接引用它。

## 宿主契约

完整合成后端基线为 `0.2.2-rc.5`、`0.3.0-rc.2`、`0.3.0-rc.4`；当前安装的 DSH Desktop `0.4.0-rc.1` 由 `scripts/host-smoke.mjs` 隔离合成回归验证。真实订阅与实装界面验收另行记录，不由此合成基线代替。下表省略 `@deepseek-ai/` 前缀。

| 宿主包 | 用途与兼容处理 |
| --- | --- |
| dsh-agent-loop | 以 `AgentLoop` 核对普通推理的调用来源，跟踪入队和 pre-step |
| dsh-command-compact | 用 `apply` 核对手动压缩命令 |
| dsh-compaction-basic | 用 `BasicCompactionEngine` 核对摘要来源 |
| dsh-credentials | `credentialKey` 构造账号、安装标识、设置和目录快照键 |
| dsh-llm | `LlmAdapter`、`LlmError`、`attributionHeaders`、`isAgentLoopRequest`、`isContextWindowExceededError` |
| dsh-session、dsh-session-store | 优先使用旧版 session 的 `appendPluginRecord`。缺少该导出时从新版 store 加载，写入宿主自己的会话实例 |
| dsh-session-title-first-prompt-llm | 用 `apply` 核对首条消息标题来源 |
| dsh-session-title-all-prompts-llm | 用 `apply` 核对全会话标题来源 |
| cordis、schemastery | Cordis 4.1–4.3 (^4.1.0) 的 `symbols` 和服务注入，Schemastery 3.19–3.21 (^3.19.0) 的配置 schema |

DSH 的 app-boot 会检查 DSH peer，包括 npm 标为可选的项。DSH peer 使用 `*`，宿主版本号本身不会阻止 profile 加载。宿主负责解析这些包，以保持类、函数和会话实例的身份一致。插件按实际 API 选择兼容路径，上述 Windows 版本是验证基线。

新版 `connection.admit()` 访问独立认证服务：DSH 0.4 使用规范的 `connection:authentication` 键，DSH 0.3 使用 `connection.authentication`。检测到任一服务时优先注入 `connection:authentication`（0.4+），否则回退 `connection.authentication`（0.3），并在注入它的作用域注册入站监听；DSH 0.2 旧版连接服务自行认证。两个分支均要求 owner 并验证本机地址。认证服务不可用且入站校验失败时，继续交给 DSH 处理请求，本次请求不会获得订阅调用权限。`connection.fetch` 精确路由由宿主只允许 owner Peer 调用；插件在设置 API（含不可用状态路由）处理函数中额外执行纵深 `owner` Peer 校验，`share-viewer` 等非 owner 主体返回 HTTP 403，同时兼容宿主仅传入 `request` 时 `peer === undefined` 的情况。

## 请求与状态契约

### 来源与原生队列

DSH 在 `agent/pre-step` 前认领 inbox。该阶段返回拒绝会结束回合，因此 GPT Kit 仅在此记录来源，实际推理入口通过 `llm/stream` 与 adapter 共同核验权限。凭据关联本机回环 owner 请求及对应的入队事件，持久会话记录支持重启和分叉。工作目录、权限、AGENTS 指令等原生上下文可伴随已核验的本人回合。自动标题独立启用，手动及自动压缩沿用宿主生命周期。

真实后台作业完成和子代理回报可随本人回合进入模型，空闲时单独唤醒产生零订阅请求，具备归属证明的回报保留给下一次本人请求。独立子代理及未经核验的访问在推理前拒绝。来源日志避免写入子代理会话。测试应同时检查宿主是否保存本人消息、后续正常回合能否继续及拒绝路径的上游调用数。

### 缓存与 Responses

- `prompt_cache_key` 与 HTTP `session_id` 使用同一稳定的账号连接、模型、会话标识。压缩复用原键、有序输入、工具及最近的推理档位，并以 `tool_choice: none` 禁止工具执行。标题使用独立键。直接使用 DSH 的函数工具，包括 `web_search`。
- 以 `store: false`、`stream: true` 使用 Responses。加密推理及原生输出项只在连接、模型、会话、正文摘要与前缀身份一致时回放；其他情况从可见历史重建。回归核对真实宿主投影和实际发送的序列化前缀。客户端能验证前缀稳定，缓存命中由上游决定。
- 发送请求时省略 SIWC 不支持的 `max_output_tokens`。普通流收到该原因的主动截断时，已有正文和已知用量可保存，未完成工具不执行。残缺标题和摘要由宿主按失败处理。测试缺失 Content-Type 的 SSE、终态 output 为空但中间输出项完整、传输中断及结构化失败。
- 图片用宿主 `attachmentId` 识别，同一请求内相同附件复用投影，保留消息和图片顺序。卸载的图片以固定文本表示，避免传输本机路径。超预算时沿用宿主卸载流程。`readImageRequest` 目标同时携带 `width`、`height`、`maxImageBytes`、`imageTargetBytes`（DSH 0.3）与 `maxBytes`（DSH 0.2），两代宿主保持相同的 2048x2048 尺寸和 2 MiB 目标字节上限。

### 目录、限流与凭据

- 模型目录按活动连接隔离，过期的已缓存模型仍可继续对话并后台更新。冷目录临时故障自动重新发现，账号切换、断开及授权状态变化时取消旧发现任务。未经核验的推理调用不得在模型准备阶段触发目录查询或令牌刷新。
- 目录快照持久化在独立的 `credentialKey(name, 'catalog')` 凭据记录中，与设置键分离，保证 profile 隔离、原子写入和跨进程锁，并使目录损坏不影响设置、用量和昵称。记录只保存模型 `id`、`name`、原始 `inputModalities`、`reasoningSummary`、`efforts`、`defaultEffort` 和正整数 `contextWindow` 白名单字段，不保存令牌、Cookie、邮箱、客户端 ID、subject、ID token 或上游原始字段。缺失、版本不符、连接不匹配或字段损坏时读取返回空并可被安全覆盖；原型污染键会被拒绝。`CatalogStore.save` 把 `canSave` 核对移入同一个 `credentials.modifyRecord` 事务：获取全局锁时已从磁盘对账整个凭据文档，`Accounts.isCurrentActiveConnection` 在事务内通过非嵌套 `readRecord` 核对 `(registrationId, connectionId)` 仍是当前活动连接，随后才更新目录，从而消除校验与写入之间的 TOCTOU 窗口；迟到读取不能复活已断开或移除的注册，也不能覆盖较新连接的快照，且写事务不会嵌套。有效空目录（上游 `models` 为空数组，或数组中仅含结构有效且 `visibility` 非 `list` 的模型）在事务内原子删除该注册的旧快照；畸形非空输入、上游错误或旧连接迟到的空目录不会删除现有有效快照。发布工作流 `.github/workflows/publish.yml` 的 `rootFiles` 白名单包含 `CHANGELOG.md`，保持与 22 文件发布包一致。
- 冷启动 `listModels()`、`cachedModel()` 和插件 `apply()` 的 `warmup()` 先从磁盘快照恢复模型；过期快照仍立即返回并触发一次后台实时刷新，同时发布 `llm/models-updated`。无有效账号时 warmup 和离线缓存读取不产生网络请求。收到有效目录读取结果后停止该连接的待执行或延迟发现任务。断开连接和移除账号会清理内存及磁盘快照；连接标识变化后旧快照被忽略。`clearRegistration`、`reconcileDiscovery` 和账号修订检查会使进行中的恢复失效；恢复期间完成实时读取会提交并持久化新目录，warmup 在恢复后会重新核对当前账号，不发布或发现旧连接。
- 后台目录发现与设置 `/models` 统一令牌刷新：`tokenNeedsRefresh` 在访问令牌距过期不足 60 秒时先通过 `accounts.access()` 轮换，再请求目录；目录响应为 `invalid_token`、`token_expired`、`access_token_expired`、`HTTP_401` 或 `unauthorized` 时刷新并重试一次。`isCatalogUnauthorized` 只用于目录，不改变流式响应仅对明确过期码重试的边界。刷新遇到 `ACCOUNT_CHANGED`、`SIGN_IN_REQUIRED`、`REAUTH_REQUIRED` 或 HTTP 429/500/502/503/504 时原样传递，其余不确定传输或存储故障转为 `CATALOG_REFRESH_DEFERRED`。
- 后台刷新失败不会清空已加载或已恢复的模型。临时故障按 15 秒起、上限 5 分钟的有界指数退避重试；`CATALOG_REFRESH_DEFERRED` 按 60 秒起、上限 5 分钟退避并自动恢复，冷却期间重复读取选择器不会重启刷新。账号切换、断开、授权状态变化以及成功读取会停止旧任务。
- `canReadImages` 不参与目录缓存身份键。快照保存账号原始模态与能力条目，按当前宿主附件能力惰性投影并缓存 `inputModalities`；能力开关变化时立即重新投影，不使缓存失效也不增加目录请求。
- 宿主重试策略覆盖明确的瞬时服务和传输故障，最多两次重试。重试固定原账号、模型和缓存输入。普通 HTTP 429 显示状态并由本人再次提交，不自动重复请求。只有 HTTP 或 SSE 明确报告 `subscription_sharing_usage_limit_exceeded` 才进入额度暂停。
- 每个注册独立保存签发的客户端 ID 和令牌，Windows DPAPI 保护账号敏感数据。双进程同步使用共享凭据存储的事务保证连接与令牌轮转一致。锁内先停用，锁外撤销，观察端清理失效的解密数据。发生存储异常时验证额度暂停回退、显式恢复和迟到旧错误的时序。

## 复测

在独立源码副本根目录运行，使用 Node.js 22.19.0 或更高版本。项目直接加载 ESM 和客户端脚本，没有编译步骤。`npm ci` 会替换当前目录的 node_modules，避免在运行中的开发链接上执行。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm pack --dry-run --ignore-scripts
```

`test/host-compatibility.test.js` 模拟 DSH 0.2/0.3/0.4 的模块和服务，检查来源记录只允许本机 owner 创建，覆盖 `connection:authentication`（0.4）、`connection.authentication`（0.3）、旧版统一连接和缺少认证服务四种模式，以及 `share-viewer` 主体无 owner 记录并在派发前被拒绝。`test/settings-release.test.js` 覆盖不可用设置路由的 `requestBody: 'buffered'`、`peer === undefined` / owner 与 `share-viewer` 403 语义，以及全部设置路由对非 owner Peer 的拒绝。`test/catalog-persistence.test.js` 与 `test/catalog-refresh.test.js` 覆盖目录白名单持久化、损坏降级、原型污染键拒绝、写入守卫与迟到读取、双宿主排队锁和事务内 TOCTOU 消除、非嵌套 `modifyRecord` 断言、有效空目录清除旧快照与畸形/失败/旧连接保留、冷启动恢复与 warmup、恢复/实时读取及账号切换竞态、令牌主动与被动刷新、退避恢复、能力重新投影、断开/移除清理、插件 `apply()` 事件发布及 22 文件发布白名单；配合 `test/catalog-recovery.test.js` 检查后台发现状态机。完整测试还覆盖缓存、附件、流式响应、重试和账号隔离。

Windows 下可额外用已安装的 DSH 0.4 Desktop 后端测试。将安装目录换成本机包含 `DeepSeek Harness.exe` 和 `resources/app.asar` 的目录。

```powershell
$install = 'C:\Apps\DSH'
node scripts/host-smoke.mjs $install
node scripts/host-smoke.mjs $install --link
```

两种模式都在 `node_modules/.gpt-smoke-*` 创建独立目录、profile、凭据文件和会话。默认复制运行文件，`--link` 使用指向临时源码副本的目录联接。脚本以 Node 模式启动安装包内置 CLI，只监听回环随机端口，结束时关闭测试进程并解除测试联接。诊断资料留在临时目录，重装依赖前按需保留。

测试使用真实模块图、设置空状态、模型目录、会话 RPC、来源记录和重试。仅在临时 profile 加载 `scripts/host-fixture.mjs`，用合成账号和模拟目录、Responses 传输，不需要授权或 API 密钥。检查普通流、503 和断流各重试一次、429 不重试、重试输入与工具顺序及缓存键、首条消息标题独立缓存键、手动压缩复用会话键，以及三种直接调用均被拒绝。脚本还验证真实 `LocalAttachmentStore` 的图片附件准入与投影：发送 PNG 图片回合，核对上游收到 `data:image/png;base64,` 形式的 `input_image`；在 DSH `0.4.0-rc.1` 上另验证持久化磁盘目录快照冷启动时在无网络保护下恢复模型且记录不含令牌、邮箱等密钥，并通过 `connection.createPeer` / `createSharedFetchHandler` 验证 `share-viewer` 对状态与动作路由均收到 403。此脚本使用 0.3/0.4 的 `models/catalog` 和客户端模块图接口，不能用来证明旧版后端或实际界面已验收。

涉及宿主升级或来源、缓存的改动还应按影响面验证自动压缩、全会话标题、持久队列顺序、分叉/重启、作业及子代理回报、多图、账号切换、双宿主撤销与额度恢复。实际 DSH 安装与真实订阅使用属于独立验证，记录对应版本、测试数据、实际覆盖范围和剩余问题。
