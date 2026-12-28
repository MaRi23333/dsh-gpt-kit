# 更新日志

## 0.1.4

- 更新可选 `peerDependencies`：`@deepseek-ai/cordis` 为 `^4.1.0`，`@deepseek-ai/schemastery` 为 `^3.19.0`，覆盖 DSH `0.4.0-rc.1` 使用的 `cordis@4.3.0` / `schemastery@3.21.0` 并保持 DSH 0.2/0.3 兼容，不添加 `engines.dsh` 版本门禁。
- `src/origin.js` 优先使用 DSH 0.4 规范的 `connection:authentication` 服务键，并保留 DSH 0.3 `connection.authentication` 与 DSH 0.2 统一 `connection` 服务的回退。
- `registerUnavailableSettings` 补齐 DSH `0.4.0-rc.1` 所需的 `requestBody: 'buffered'`；设置 API 处理函数增加纵深 `owner` Peer 校验，对 `share-viewer` 等非 owner 主体返回 HTTP 403，同时保持 `peer === undefined` 兼容。
- 扩展 `scripts/host-smoke.mjs` 在 DSH `0.4.0-rc.1` 上的离线宿主集成检查，除真实 `LocalAttachmentStore` 图片附件外，还验证持久化磁盘目录快照的冷启动离线恢复与 `share-viewer` 403 拒绝。

## 0.1.3

- 图片附件投影同时提供 DSH `0.3.0-rc.4` 所需的 `maxImageBytes` / `imageTargetBytes` 与 DSH `0.2.2-rc.5` 使用的 `maxBytes`，保持 2048x2048、2 MiB 目标字节上限和现有请求预算不变，修复新版宿主 `readImageRequest` 以 `INVALID_ATTACHMENT_REF` 拒绝图片请求的问题。
- 新增 DSH 0.3 严格目标契约与 DSH 0.2 旧版目标契约的单元测试，并扩展 `scripts/host-smoke.mjs` 通过真实 `LocalAttachmentStore` 验证 PNG 图片附件准入与投影。

## 0.1.2

- 将账号模型目录快照持久化到按 profile 隔离的凭据存储（`catalog`），仅保存模型能力白名单字段，不包含令牌、Cookie、邮箱或上游原始负载。损坏或版本不匹配的记录会被忽略并可安全覆盖，不影响设置、用量和昵称。
- 冷启动时从磁盘快照立即恢复模型列表并发布 `llm/models-updated`；后台发现会主动刷新临期访问令牌，并在目录请求返回 401 时统一重试一次。无有效账号时不产生网络请求。
- 后台目录刷新遇到 `CATALOG_REFRESH_DEFERRED` 或临时故障时保留已加载模型，按有界指数退避自动重试，不再永久停在延迟状态。
- 图片输入能力不再进入目录缓存键，宿主附件能力变化时直接重新投影已缓存模型，不触发额外目录请求。
- 断开连接和移除账号时清理内存与磁盘目录快照；目录快照写入将当前活动连接核对移入同一凭据写事务，并通过非嵌套 `readRecord` 读取已对账凭据，消除校验与写入之间的 TOCTOU 窗口，迟到读取不会复活已断开或移除的注册，也不会覆盖较新连接的快照；修复账号切换、恢复和后台发现并发时的旧连接目录残留问题。
- 有效空目录响应（如 `{ models: [] }` 或仅含隐藏模型）会原子清除磁盘旧快照，避免离线冷启动继续显示过期模型；畸形输入或上游失败不会清除现有有效快照，旧连接迟到的空响应也不会删除新连接的快照。
- 发布包包含更新日志。

## 0.1.1

- 适配 Windows DSH `0.3.0-rc.2` 与 `0.2.2-rc.5` 的模型目录、设置和会话模块图接口。
- DSH peer 依赖改为可选的 `*` 范围，由宿主版本校验器检查兼容性，不再限制 profile 加载。
- 完善本机 owner 来源校验对旧版连接服务和拆分认证服务的兼容。

## 0.1.0

- 首次公开发布：通过 Sign in with ChatGPT 将个人 DSH profile 连接到 ChatGPT 订阅并就绪为 `chatgpt-plan` 提供商。
- 支持 Responses 流式对话、宿主函数工具、提示缓存、手动及自动压缩、会话标题，以及带身份校验的附件输入。
- 提供模型目录与可见性设置、账号管理、本机代理、用量统计和订阅额度暂停/恢复。
