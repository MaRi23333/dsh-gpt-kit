window.__ModuleLoader__.load({
  id: 'dsh-gpt-kit',
  factory(require) {
    const { createElement: h, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } = require('react')
    const namespace = 'settings.dsh-plan-connect'
    const usageUrl = 'https://chatgpt.com/settings/usage'
    const tabs = ['account', 'usage', 'models', 'network']
    const usagePeriods = ['week', 'today', 'total']
    const en = {
      nav: 'ChatGPT', subtitle: 'Subscription', account: 'Account', usage: 'Usage', models: 'Models', network: 'Network',
      loading: 'Loading ChatGPT settings…', disabled: 'ChatGPT subscriptions are disabled in this DSH configuration.',
      unsupportedPlatform: 'ChatGPT subscriptions in DSH currently require Windows.',
      disconnected: 'Disconnected', 'identity-only': 'Subscription permission needed', connected: 'Connected',
      expired: 'Sign-in expired', signIn: 'Continue with ChatGPT', reconnect: 'Sign in again', allow: 'Allow subscription usage',
      disconnect: 'Disconnect', add: 'Add account or workspace', choose: 'Switch', current: 'In use',
      'disconnect-pending': 'Disconnected here · Revocation pending', retryRevocation: 'Retry revocation',
      revocationHelp: 'DSH has stopped using this connection. Retry revocation in DSH or check connected apps in ChatGPT.',
      revocationBusy: 'This connection is already being revoked. Try again shortly.',
      accounts: 'Accounts and workspaces', unnamedAccount: 'ChatGPT account', more: 'Account actions',
      connectedSub: 'ChatGPT subscription active on this device',
      rename: 'Edit nickname', nickname: 'Account nickname', nicknameHelp: 'Saved on this device. Clear the field to remove the nickname.',
      nicknamePlaceholder: 'e.g. Work workspace', saveNickname: 'Save nickname', cancelEdit: 'Cancel',
      nicknameSaved: 'Nickname saved.', nicknameInvalid: 'Enter a single-line nickname of up to 48 characters.',
      policy: 'Connect your ChatGPT account to use your subscription in DSH.',
      privacy: 'Privacy before connecting',
      privacyStorage: 'DSH stores a random installation ID, your ChatGPT account and registration details, settings, and local usage on this device. Windows encrypts saved authorization credentials.',
      privacyAuthorization: 'DSH sends the installation ID to OpenAI for sign-in. When you reauthorize, OpenAI may also receive saved sign-in information to identify the existing connection.',
      privacyRequests: 'When you use a ChatGPT subscription model, DSH sends the conversation context, included images, system instructions, and tool definitions, calls and results needed for the request to OpenAI.',
      privacyControls: 'Disconnect stops DSH from using the connection and keeps the registration. If revocation is pending, DSH keeps an encrypted refresh token for retrying it. Remove also clears the saved registration, nickname, local usage and model preferences.',
      connectHint: 'Connect a ChatGPT subscription in Settings → ChatGPT.',
      reconnectHelp: 'Sign in again to use this account’s subscription.', permissionHelp: 'Allow subscription usage in ChatGPT to load your models.',
      manualSignIn: 'Use another browser', waiting: 'Finish sign-in in a browser on this device.',
      opening: 'Open authorization page', cancel: 'Cancel sign-in', copyLink: 'Copy authorization link',
      prepareLink: 'Prepare authorization link',
      linkCopied: 'Authorization link copied.', copyManually: 'Select and copy the authorization link below.',
      signingOut: 'Disconnecting…', signedOut: 'Disconnected.', cancelled: 'Sign-in cancelled.',
      remotePending: 'Disconnected here. Revocation is still pending.',
      remove: 'Remove account', removeTitle: 'Remove this ChatGPT account?', keepAccount: 'Keep account', confirmRemove: 'Confirm removal',
      removeHelp: 'This clears this account’s connection, nickname, local usage and model preferences.',
      removing: 'Removal pending', removalInProgress: 'Removing account…', removed: 'Account removed.',
      removalUnconfirmed: 'Account removed from DSH. Check ChatGPT settings to confirm remote revocation.',
      removalFailed: 'Could not finish removing the account. Try removing it again from this list.',
      declined: 'ChatGPT authorization was declined.', timeout: 'Sign-in timed out. Try again.',
      busy: 'Another ChatGPT account action is in progress.', mismatch: 'Choose the same ChatGPT account and workspace when signing in again.',
      authorizationFailed: 'ChatGPT authorization could not be completed. Try again.',
      accountChanged: 'The ChatGPT connection changed. Refresh and try again.',
      unavailable: 'Could not complete the action. Check your connection and try again.',
      manage: 'Manage ChatGPT usage', quota: 'Review your plan allowance and this app’s limit in ChatGPT settings.',
      cacheHitRate: 'Local prompt cache hit rate', cacheHitEmpty: 'No prompt tokens recorded in this period.',
      usageTrend: 'Daily cache hit rate', usageWeekSummary: '7-day summary',
      usageDateLocale: 'en-US', usageDayEmpty: 'No usage recorded', usageDayNoTokens: 'No prompt tokens recorded',
      usagePeriod: 'Usage period', week: 'Last 7 days', today: 'Today', total: 'All time',
      usagePartial: 'Usage without daily records is included in All time.',
      local: 'Usage recorded on this device', calls: 'Completed requests', inputTokens: 'Uncached input tokens',
      outputTokens: 'Output tokens', cacheReadTokens: 'Cache reads', cacheWriteTokens: 'Cache writes',
      reasoningTokens: 'Reasoning tokens', updated: 'Last recorded', refresh: 'Refresh',
      limited: 'New ChatGPT requests are paused after a usage-limit error.', resume: 'Resume requests',
      limitReached: 'ChatGPT usage limit reached',
      usageConnect: 'Connect an account to see its local usage.',
      availableModels: 'Available models', modelHelp: 'Hidden models remain available in existing conversations.',
      showModel: 'Show in picker', defaultEffort: 'default', defaultReasoning: 'Default reasoning',
      effort_none: 'Off', effort_minimal: 'Minimal', effort_low: 'Low', effort_medium: 'Medium',
      effort_high: 'High', effort_xhigh: 'Extra high', effort_max: 'Max',
      modelConnect: 'Allow subscription usage to load available models.', modelLoading: 'Loading models…',
      modelSignIn: 'Connect a ChatGPT account to load its models.', openAccount: 'Go to Account',
      noModels: 'This account has no available models.', modelError: 'Could not load models. Try refreshing.',
      modelInvalid: 'DSH returned an incompatible model catalog. Refresh it, or fully quit and reopen DSH if the problem continues.',
      text: 'Text', image: 'Image input', context: 'Context tokens',
      titleToggle: 'Automatic titles', titleHelp: 'Generate conversation titles in the background using your ChatGPT subscription.',
      proxyLabel: 'OpenAI request proxy', proxyHelp: 'Optional HTTP or HTTPS proxy for this plugin’s OpenAI requests. The browser uses its own connection.',
      proxyPlaceholder: 'http://127.0.0.1:8080', proxyInvalid: 'Enter an HTTP or HTTPS address with no credentials or path.',
      save: 'Save', saved: 'Saved', check: 'Check connection', networkOk: 'OpenAI identity service is reachable.',
      networkFailed: 'Could not reach the OpenAI identity service with the saved settings.',
      welcome: 'Using your ChatGPT subscription', gotIt: 'Got it', enableTitles: 'Enable automatic titles',
      welcomeBody: 'Chats and context compaction use your subscription when routed to a subscription model. Automatic titles also use it when enabled.',
      welcomeManage: 'Turn them off in Models.',
    }
    const zh = {
      nav: 'ChatGPT', subtitle: '订阅', account: '账号', usage: '用量', models: '模型与能力', network: '网络',
      loading: '正在读取 ChatGPT 设置…', disabled: '当前 DSH 配置已停用 ChatGPT 订阅接入。',
      unsupportedPlatform: 'DSH 的 ChatGPT 订阅接入目前支持 Windows。',
      disconnected: '未连接', 'identity-only': '待授权', connected: '已连接',
      expired: '授权已失效', signIn: '使用 ChatGPT 继续', reconnect: '重新登录', allow: '授权使用订阅',
      disconnect: '断开连接', add: '添加账号或工作区', choose: '切换', current: '当前使用',
      'disconnect-pending': '本机已断开 · 待撤销授权', retryRevocation: '重试撤销授权',
      revocationHelp: 'DSH 已停止使用此连接。你可以在 DSH 重试撤销，或在 ChatGPT 查看已连接的应用。',
      revocationBusy: '正在撤销此连接的授权，请稍后重试。',
      accounts: '账号与工作区', unnamedAccount: 'ChatGPT 账号', more: '账号操作',
      connectedSub: '本机 ChatGPT 订阅通道已就绪',
      rename: '编辑备注', nickname: '账号备注', nicknameHelp: '备注只保存在本机，清空后即可移除。',
      nicknamePlaceholder: '例如「公司工作区」', saveNickname: '保存备注', cancelEdit: '取消',
      nicknameSaved: '备注已保存。', nicknameInvalid: '请填写一行备注，最多 48 个字符。',
      policy: '连接 ChatGPT 账号后，即可在 DSH 使用你的订阅。',
      privacy: '连接前的隐私说明',
      privacyStorage: 'DSH 在本机保存随机安装标识、ChatGPT 账号和注册信息、设置及本机用量。Windows 会加密保存的授权凭据。',
      privacyAuthorization: '登录时，DSH 会将安装标识发送给 OpenAI。重新授权时，OpenAI 还可能收到已有的登录信息，用于识别原有连接。',
      privacyRequests: '使用 ChatGPT 订阅模型时，DSH 会将请求所需的对话上下文、图片、系统指令，以及工具定义、调用和结果发送给 OpenAI。',
      privacyControls: '断开后 DSH 会停止使用该连接并保留账号注册。若仍待撤销授权，DSH 会加密保留刷新令牌以供重试。移除还会清除保存的注册、备注、本机用量和模型偏好。',
      connectHint: '在「设置 → ChatGPT」连接你的 ChatGPT 订阅。',
      reconnectHelp: '重新登录后可继续使用该账号的订阅。', permissionHelp: '在 ChatGPT 授权订阅用量后，即可加载可用模型。',
      manualSignIn: '换个浏览器授权', waiting: '请在本机浏览器完成授权。',
      opening: '打开授权页面', cancel: '取消登录', copyLink: '复制授权链接',
      prepareLink: '生成授权链接',
      linkCopied: '已复制授权链接。', copyManually: '请选择并复制下方的授权链接。',
      signingOut: '正在断开…', signedOut: '已断开连接。', cancelled: '已取消登录。',
      remotePending: '本机已断开，仍待撤销授权。',
      remove: '移除账号', removeTitle: '移除此 ChatGPT 账号？', keepAccount: '保留账号', confirmRemove: '确认移除',
      removeHelp: '移除后会清除该账号在本机的连接、备注、用量和模型显示偏好。',
      removing: '待完成移除', removalInProgress: '正在移除账号…', removed: '账号已移除。',
      removalUnconfirmed: '已从 DSH 移除账号。请在 ChatGPT 设置中确认远端是否已撤销授权。',
      removalFailed: '未能完成账号移除，请在列表中重试。',
      declined: '已拒绝 ChatGPT 授权。', timeout: '登录超时，请重试。',
      busy: '正在处理另一项 ChatGPT 账号操作。', mismatch: '请重新登录同一个 ChatGPT 账号和工作区。',
      authorizationFailed: 'ChatGPT 授权未完成，请重试。',
      accountChanged: 'ChatGPT 连接已变更，请刷新后重试。',
      unavailable: '操作未完成，请检查连接后重试。',
      manage: '查看 ChatGPT 用量', quota: '在 ChatGPT 设置中可查看订阅额度和 DSH 的用量限制。',
      cacheHitRate: '本机提示词缓存命中率', cacheHitEmpty: '所选时段暂无提示词统计。',
      usageTrend: '每日缓存命中率', usageWeekSummary: '近 7 天汇总',
      usageDateLocale: 'zh-CN', usageDayEmpty: '暂无用量记录', usageDayNoTokens: '暂无提示词统计',
      usagePeriod: '用量统计范围', week: '近 7 天', today: '今日', total: '总计',
      usagePartial: '缺少日期明细的旧用量仅计入总计。',
      local: '本机记录的用量', calls: '已完成请求', inputTokens: '未缓存输入 Token',
      outputTokens: '输出 Token', cacheReadTokens: '缓存读取', cacheWriteTokens: '缓存写入',
      reasoningTokens: '推理 Token', updated: '最近记录', refresh: '刷新',
      limited: '达到用量限制，已暂停新的 ChatGPT 请求。', resume: '恢复请求',
      limitReached: '已达到 ChatGPT 用量限制',
      usageConnect: '连接账号后可查看本机用量。',
      availableModels: '可用模型', modelHelp: '已有会话仍可使用已隐藏的模型。',
      showModel: '在选择器中显示', defaultEffort: '默认', defaultReasoning: '默认推理档位',
      effort_none: '关闭', effort_minimal: '极低', effort_low: '低', effort_medium: '中',
      effort_high: '高', effort_xhigh: '很高', effort_max: '最高',
      modelConnect: '授权使用订阅后即可加载模型。', modelLoading: '正在加载模型…',
      modelSignIn: '连接 ChatGPT 账号后即可加载模型。', openAccount: '前往账号页',
      noModels: '这个账号暂无可用模型。', modelError: '暂时无法加载模型，请刷新重试。',
      modelInvalid: 'DSH 返回的模型目录格式不兼容。请先刷新。若问题持续，请完全退出并重新打开 DSH。',
      text: '文字', image: '图片输入', context: '上下文 Token',
      titleToggle: '自动标题', titleHelp: '用 ChatGPT 订阅在后台生成会话标题。',
      proxyLabel: 'OpenAI 请求代理', proxyHelp: '可选 HTTP 或 HTTPS 代理，只影响本插件的 OpenAI 请求。浏览器使用自己的网络连接。',
      proxyPlaceholder: 'http://127.0.0.1:8080', proxyInvalid: '请输入不含凭据或路径的 HTTP 或 HTTPS 地址。',
      save: '保存', saved: '已保存', check: '检查连接', networkOk: 'OpenAI 身份服务可达。',
      networkFailed: '使用当前设置无法访问 OpenAI 身份服务。',
      welcome: '关于 ChatGPT 订阅用量', gotIt: '知道了', enableTitles: '开启自动标题',
      welcomeBody: '对话与上下文压缩选用订阅模型时会计入用量。开启自动标题也会使用订阅。',
      welcomeManage: '可在「模型与能力」随时关闭。',
    }
    const feedback = {
      DISABLED: 'disabled', PROFILE_DISABLED: 'disabled', UNSUPPORTED_PLATFORM: 'unsupportedPlatform',
      DISCONNECTED: 'signedOut', REVOCATION_UNCONFIRMED: 'remotePending', CANCELLED: 'cancelled',
      REMOVED: 'removed', REMOVAL_REVOCATION_UNCONFIRMED: 'removalUnconfirmed', REMOVAL_FAILED: 'removalFailed',
      AUTHORIZATION_DECLINED: 'declined', AUTHORIZATION_TIMEOUT: 'timeout', INVALID_PROXY: 'proxyInvalid',
      AUTHORIZATION_BUSY: 'busy', ACCOUNT_MISMATCH: 'mismatch', ACCOUNT_CHANGED: 'accountChanged',
      REVOCATION_BUSY: 'revocationBusy',
      AUTHORIZATION_FAILED: 'authorizationFailed', REAUTH_REQUIRED: 'reconnectHelp',
      NICKNAME_SAVED: 'nicknameSaved', INVALID_NICKNAME: 'nicknameInvalid',
      NETWORK_OK: 'networkOk', NETWORK_FAILED: 'networkFailed',
    }
    const styles = `
.dpc{
  --ink:var(--dsw-alias-label-primary,CanvasText);
  --muted:var(--dsw-alias-label-secondary,color-mix(in srgb,var(--ink) 64%,transparent));
  --surface:var(--dsw-alias-bg-layer-1,Canvas);
  --card:color-mix(in srgb,var(--ink) 4%,var(--surface));
  --card-hi:color-mix(in srgb,var(--ink) 7.5%,var(--surface));
  --elevated:var(--surface);
  --hair:color-mix(in srgb,var(--ink) 8%,transparent);
  --hover:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,var(--ink) 10%,var(--surface)));
  --focus:var(--dsw-focus-ring-color,var(--ink));
  --success:var(--dsw-alias-state-success-primary,#10b981);
  --warn:var(--dsw-alias-state-warn-primary,#d97706);
  --danger:var(--dsw-alias-state-error-primary,#dc2626);
  --shadow-soft:0 1px 3px color-mix(in srgb,#000 7%,transparent);
  --shadow-pop:0 10px 28px color-mix(in srgb,#000 14%,transparent);
  color:var(--ink);font-size:14px;line-height:1.5;min-width:0;padding-bottom:24px;
}
@media (prefers-color-scheme:dark){
  .dpc{
    --card:color-mix(in srgb,var(--ink) 4.5%,var(--surface));
    --card-hi:color-mix(in srgb,var(--ink) 9%,var(--surface));
    --elevated:color-mix(in srgb,var(--ink) 8.5%,var(--surface));
    --hair:color-mix(in srgb,var(--ink) 10%,transparent);
    --shadow-soft:0 1px 4px color-mix(in srgb,#000 32%,transparent);
    --shadow-pop:0 12px 32px color-mix(in srgb,#000 50%,transparent);
  }
}
:is(.dark,[data-theme=dark]) .dpc{
  --card:color-mix(in srgb,var(--ink) 4.5%,var(--surface));
  --card-hi:color-mix(in srgb,var(--ink) 9%,var(--surface));
  --elevated:color-mix(in srgb,var(--ink) 8.5%,var(--surface));
  --hair:color-mix(in srgb,var(--ink) 10%,transparent);
  --shadow-soft:0 1px 4px color-mix(in srgb,#000 32%,transparent);
  --shadow-pop:0 12px 32px color-mix(in srgb,#000 50%,transparent);
}
.dpc h2,.dpc h3,.dpc p{margin:0}
.dpc h2{font-size:22px;line-height:1.15;letter-spacing:-.025em;font-weight:650}
.dpc h3{font-size:14px;line-height:1.35;font-weight:620;letter-spacing:-.01em}
.dpc .dpc-muted{color:var(--muted);overflow-wrap:anywhere}
.dpc .dpc-foot{font-size:12px;color:var(--muted);padding-inline:4px;overflow-wrap:anywhere}
.dpc .dpc-stack{display:grid;gap:14px;min-width:0}

/* Header & Floating Segmented Pill Tablist */
.dpc .dpc-top{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px 14px;margin-bottom:18px;min-width:0}
.dpc .dpc-brand{display:flex;align-items:baseline;gap:8px;min-width:0}
.dpc .dpc-sub{font-size:12px;color:var(--muted);font-weight:500;letter-spacing:.02em}
.dpc [role=tablist],.dpc .dpc-usage-periods{display:inline-flex;align-items:center;flex-wrap:wrap;gap:2px;padding:4px;border-radius:16px;background:var(--card);max-width:100%;min-width:0}
.dpc .dpc-usage-periods{justify-self:start;background:var(--card-hi)}
.dpc [role=tab],.dpc .dpc-usage-periods button{background:transparent;color:var(--muted);border:0;border-radius:999px;padding:6px 13px;font-size:13px;font-weight:500;line-height:1.3}
.dpc [role=tab]:hover:not([aria-selected=true]),.dpc .dpc-usage-periods button:hover:not([aria-pressed=true]){color:var(--ink)}
.dpc [role=tab][aria-selected=true],.dpc .dpc-usage-periods button[aria-pressed=true]{background:var(--elevated);color:var(--ink);font-weight:620;box-shadow:var(--shadow-soft)}

/* Tonal Surface Cards (Borderless Swiss Minimalism) */
.dpc .dpc-block{border-radius:16px;background:var(--card);padding:16px 18px;display:grid;gap:12px;min-width:0}
.dpc .dpc-hero{position:relative;overflow:hidden;border-radius:18px;background:var(--card);padding:18px 20px;display:grid;gap:14px;min-width:0}
.dpc .dpc-hero::before{content:'';position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle at 12% 26%,color-mix(in srgb,var(--ink) 6%,transparent),transparent 62%)}
.dpc .dpc-hero[data-tone=warn]::before{background:radial-gradient(circle at 12% 24%,color-mix(in srgb,var(--warn) 18%,transparent),color-mix(in srgb,#fb923c 8%,transparent) 42%,transparent 72%)}
.dpc .dpc-hero[data-tone=idle]::before{background:radial-gradient(circle at 12% 26%,color-mix(in srgb,var(--ink) 4%,transparent),transparent 60%)}
.dpc .dpc-usage-card::before{display:none}
.dpc .dpc-hero>*{position:relative;z-index:1;min-width:0}
.dpc .dpc-hero-main{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px 16px;min-width:0}
.dpc .dpc-hero-id{display:flex;align-items:center;gap:13px;min-width:0;flex:1 1 200px}

/* Swiss Geometric Precision Status Emblem (monochrome flat, circular) */
.dpc .dpc-orb{position:relative;width:42px;height:42px;border-radius:50%;corner-shape:round;flex:none;display:grid;place-items:center;background:var(--ink);color:var(--surface);box-shadow:var(--shadow-soft)}
.dpc .dpc-orb svg{display:block;width:24px;height:24px}
@media (prefers-reduced-motion:no-preference){
  .dpc .dpc-orb[data-tone=connected] svg{animation:dpc-orbit 28s linear infinite}
}
.dpc .dpc-orb[data-tone=warn]{background:color-mix(in srgb,var(--warn) 16%,var(--surface));color:var(--warn);border:1px solid color-mix(in srgb,var(--warn) 34%,transparent);box-shadow:none}
.dpc .dpc-orb[data-tone=idle]{background:var(--elevated);color:var(--muted);border:1px solid var(--hair);box-shadow:none}

/* Rows, Actions & Monochrome Pill Controls */
.dpc .dpc-row{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0}
.dpc .dpc-row>div,.dpc .dpc-row>strong{min-width:0}
.dpc .dpc-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.dpc button,.dpc input{font:inherit;color:inherit}
.dpc button,.dpc summary{cursor:pointer;line-height:1.35}
.dpc button:disabled{cursor:default;opacity:.48}
.dpc button:focus-visible,.dpc a:focus-visible,.dpc summary:focus-visible,.dpc input:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.dpc .dpc-button{box-sizing:border-box;max-width:100%;min-height:32px;background:var(--elevated);border:1px solid var(--hair);border-radius:999px;padding:6px 14px;font-size:13px;font-weight:500;text-align:center;text-wrap:balance;box-shadow:var(--shadow-soft)}
.dpc .dpc-button:hover:not(:disabled){background:var(--hover)}
.dpc .dpc-button.dpc-quiet{background:transparent;border-color:transparent;box-shadow:none;color:var(--muted)}
.dpc .dpc-button.dpc-quiet:hover:not(:disabled){background:var(--card-hi);color:var(--ink)}
.dpc .dpc-button.dpc-primary{background:var(--ink);border-color:transparent;color:var(--surface);font-weight:550;box-shadow:none}
.dpc .dpc-button.dpc-primary:hover:not(:disabled){opacity:.88}
.dpc .dpc-button.dpc-danger{color:var(--danger)}
.dpc .dpc-link{color:var(--ink);font-size:13px;font-weight:500;text-underline-offset:3px;text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--ink) 35%,transparent);overflow-wrap:anywhere}
.dpc .dpc-link:hover{text-decoration-color:var(--ink)}
.dpc .dpc-pill-link{display:inline-flex;align-items:center;gap:5px;min-height:32px;padding:6px 14px;border-radius:999px;background:var(--ink);color:var(--surface);font-size:13px;font-weight:550;text-decoration:none;max-width:100%;text-align:center}
.dpc .dpc-pill-link:hover{opacity:.88}

/* Status Dots & Badges */
.dpc .dpc-state{display:inline-flex;align-items:center;gap:6px;color:var(--muted);overflow-wrap:anywhere}
.dpc .dpc-dot{background:var(--muted);width:7px;height:7px;border-radius:50%;flex:none}
.dpc [data-state=connected] .dpc-dot,.dpc [data-state=ok] .dpc-dot{background:var(--success)}
.dpc [data-state=expired] .dpc-dot,.dpc [data-state=identity-only] .dpc-dot,.dpc [data-state=disconnect-pending] .dpc-dot{background:var(--warn)}
.dpc [data-state=failed] .dpc-dot{background:var(--danger)}
.dpc .dpc-badge{display:inline-flex;align-items:center;gap:5px;border-radius:999px;font-size:11px;font-weight:580;padding:2px 9px;background:var(--elevated);color:var(--ink);border:1px solid var(--hair);max-width:100%}
.dpc .dpc-badge .dpc-dot{width:6px;height:6px}
.dpc .dpc-badge[data-tone=warn]{background:color-mix(in srgb,var(--warn) 16%,var(--surface));color:var(--warn);border-color:transparent}

/* Account & Workspaces List (overflow visible for popover menu!) */
.dpc .dpc-account-list{padding:14px 16px;gap:10px;overflow:visible}
.dpc .dpc-account-head{padding:0 2px}
.dpc .dpc-list{padding:0;list-style:none;margin:0;display:grid;gap:6px}
.dpc .dpc-reg{padding:10px 12px;border-radius:12px}
.dpc .dpc-reg[data-current=true]{background:var(--elevated);box-shadow:var(--shadow-soft)}
.dpc .dpc-reg:not([data-current=true]):hover{background:color-mix(in srgb,var(--elevated) 55%,transparent)}
.dpc .dpc-account-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px}
.dpc .dpc-identity{flex:1 1 142px;min-width:0;overflow-wrap:anywhere}
.dpc .dpc-identity-secondary{font-size:12px;margin-top:2px}
.dpc .dpc-label-line{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px}
.dpc .dpc-label-line strong{min-width:0;font-size:14px;font-weight:600;overflow-wrap:anywhere}
.dpc .dpc-current{display:inline-flex;align-items:center;border-radius:999px;background:var(--card-hi);color:var(--ink);font-size:11px;font-weight:580;padding:1px 8px;max-width:100%}
.dpc .dpc-menu{position:relative}
.dpc .dpc-menu summary{list-style:none}
.dpc .dpc-menu summary::-webkit-details-marker{display:none}
.dpc .dpc-menu-trigger,.dpc .dpc-menu-trigger.dpc-button{display:grid;place-items:center;width:30px;height:30px;min-height:30px;padding:0;border-radius:999px}
.dpc .dpc-menu-trigger svg{display:block}
.dpc .dpc-menu-body{position:absolute;z-index:12;inset-inline-end:0;top:calc(100% + 5px);width:max-content;max-width:min(210px,calc(100vw - 42px));box-sizing:border-box;display:grid;gap:2px;padding:5px;border:1px solid var(--hair);border-radius:12px;background:var(--elevated);box-shadow:var(--shadow-pop)}
.dpc .dpc-menu-body .dpc-button{text-align:start;justify-self:stretch;border-radius:8px;padding:6px 10px;min-height:30px}
.dpc .dpc-edit{margin-top:10px;padding:12px 14px;background:var(--card);border-radius:12px;display:grid;gap:9px;min-width:0;overflow-wrap:anywhere}

/* Soft Inline Notice & Alerts */
.dpc .dpc-dialog{box-sizing:border-box;width:min(470px,calc(100% - 32px));max-height:calc(100% - 32px);overflow:auto;overflow-wrap:anywhere;border-radius:16px;background:var(--surface);color:var(--ink);border:1px solid var(--hair);padding:18px;box-shadow:var(--shadow-pop)}
.dpc .dpc-dialog[open]{display:grid;gap:12px;animation:dpc-reveal 160ms ease-out}
.dpc .dpc-dialog::backdrop{background:rgba(0,0,0,.48)}
.dpc .dpc-dialog h3{font-size:16px}
.dpc .dpc-dialog p{font-size:13px}
.dpc .dpc-error{color:var(--danger);font-size:13px;background:color-mix(in srgb,var(--danger) 9%,var(--card));border-radius:12px;padding:10px 14px;margin:0 0 12px}

/* Usage Monumental Cache Hero & Clean Stat Grid */
.dpc .dpc-hit-row{display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:12px 16px}
.dpc .dpc-hit-value{font-size:34px;line-height:1.05;font-weight:650;letter-spacing:-.03em;font-variant-numeric:tabular-nums;margin-top:4px}
.dpc .dpc-hit-unit{font-size:16px;font-weight:450;color:var(--muted);margin-inline-start:2px}
.dpc .dpc-bar{height:7px;border-radius:999px;background:var(--card-hi);overflow:hidden}
.dpc .dpc-bar-fill{height:100%;border-radius:999px;background:var(--ink);transition:width 280ms ease}
.dpc .dpc-hero[data-tone=warn] .dpc-bar-fill{background:linear-gradient(90deg,#f59e0b,#fb923c)}
.dpc .dpc-usage-trend{display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 8px;font-variant-numeric:tabular-nums}
.dpc .dpc-trend-scale{display:flex;flex-direction:column;justify-content:space-between;text-align:end;font-size:11px;color:var(--muted);line-height:16px}
.dpc .dpc-trend-plot{position:relative;grid-column:2;height:96px;cursor:pointer}
.dpc .dpc-trend-plot svg{display:block;width:100%;height:100%}
.dpc .dpc-trend-plot path{fill:none;vector-effect:non-scaling-stroke}
.dpc .dpc-trend-grid{stroke:var(--muted);opacity:.27;stroke-dasharray:2 4}
.dpc .dpc-trend-line{stroke:var(--ink);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.dpc .dpc-trend-guide{stroke:var(--muted);opacity:.65;stroke-dasharray:2 3}
.dpc .dpc-trend-dot{position:absolute;width:5px;height:5px;border-radius:50%;background:var(--ink);transform:translate(-50%,-50%);pointer-events:none}
.dpc .dpc-trend-dot[data-selected=true]{width:9px;height:9px;outline:2px solid var(--surface)}
.dpc .dpc-trend-dates{grid-column:2;display:grid;gap:2px}
.dpc .dpc-trend-dates button{min-width:0;min-height:30px;background:transparent;border:0;border-bottom:2px solid transparent;padding:2px 0;color:var(--muted);font-size:12px}
.dpc .dpc-trend-dates button[data-has-rate=true],.dpc .dpc-trend-dates button:hover,.dpc .dpc-trend-dates button[aria-pressed=true]{color:var(--ink)}
.dpc .dpc-trend-dates button[aria-pressed=true]{border-bottom-color:var(--ink);font-weight:650}
.dpc .dpc-trend-detail{grid-column:1/-1;display:flex;justify-content:flex-end;align-items:baseline;flex-wrap:wrap;gap:2px 10px;min-height:22px;margin-top:2px;color:var(--muted);font-size:12px}
.dpc .dpc-trend-detail strong{color:var(--ink);font-size:14px}
.dpc .dpc-usage{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(130px,100%),1fr));gap:14px 16px;margin:0;padding-top:14px;border-top:1px solid var(--hair)}
.dpc .dpc-usage-summary{display:grid;gap:8px;padding-top:11px;border-top:1px solid var(--hair)}
.dpc .dpc-usage-summary .dpc-usage{padding-top:0;border-top:0}
.dpc .dpc-usage div{min-width:0}
.dpc dt{font-size:12px;color:var(--muted)}
.dpc dd{margin:3px 0 0;font-variant-numeric:tabular-nums;font-size:18px;font-weight:620;letter-spacing:-.01em;overflow-wrap:anywhere}

/* Capabilities & Models Cards */
.dpc .dpc-settings-card{padding:4px 18px;gap:0}
.dpc .dpc-setting{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 0}
.dpc .dpc-setting+.dpc-setting{border-top:1px solid var(--hair)}
.dpc .dpc-setting label{display:block;font-size:14px;font-weight:600}
.dpc .dpc-setting p{font-size:12.5px;margin-top:2px}
.dpc .dpc-catalog-caption{font-size:12px}
.dpc .dpc-models-list{display:grid;gap:8px;padding:0;list-style:none;margin:0}
.dpc .dpc-model{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;padding:11px 14px;border-radius:12px;background:var(--elevated);box-shadow:var(--shadow-soft);overflow-wrap:anywhere}
.dpc .dpc-model-info{display:grid;gap:3px;min-width:0}
.dpc .dpc-model-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}
.dpc .dpc-model-head strong{font-size:13.5px;font-weight:620;overflow-wrap:anywhere}
.dpc .dpc-ctx-pill{font-size:11px;font-variant-numeric:tabular-nums;color:var(--muted);background:var(--card);border-radius:999px;padding:1px 8px}
.dpc .dpc-model-meta{display:flex;align-items:center;gap:4px 7px;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.dpc .dpc-model-meta>span+span::before{content:'·';margin-inline-end:7px;opacity:.5}
.dpc .dpc-model-effort{font-size:11.5px;color:var(--muted)}

/* Inputs & Network */
.dpc .dpc-field{box-sizing:border-box;background:var(--elevated);border:1px solid var(--hair);border-radius:11px;padding:9px 12px;width:100%;min-width:0;box-shadow:var(--shadow-soft);transition:border-color 140ms ease}
.dpc .dpc-field:focus{border-color:var(--focus)}
.dpc .dpc-field::placeholder{color:var(--muted);opacity:.8}
.dpc .dpc-network-result{border-top:1px solid var(--hair);padding-top:12px;display:inline-flex;align-items:center;gap:7px;font-size:13px}

/* Silky Monochrome Ink Switch */
.dpc .dpc-switch{display:inline-flex;align-items:center;justify-content:center;position:relative;flex:none;width:40px;height:30px;cursor:pointer}
.dpc .dpc-switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:inherit}
.dpc .dpc-track{box-sizing:border-box;width:38px;height:22px;border-radius:999px;background:color-mix(in srgb,var(--ink) 17%,var(--surface));pointer-events:none}
.dpc .dpc-track::before{content:'';display:block;width:16px;height:16px;margin:3px;border-radius:50%;background:var(--surface);box-shadow:0 1px 3px color-mix(in srgb,#000 22%,transparent);transition:transform 150ms ease}
.dpc .dpc-switch input:checked+.dpc-track{background:var(--ink)}
.dpc .dpc-switch input:checked+.dpc-track::before{transform:translateX(16px);background:var(--surface)}
.dpc .dpc-switch input:focus-visible+.dpc-track{outline:2px solid var(--focus);outline-offset:2px}
.dpc .dpc-switch input:disabled{cursor:default}
.dpc .dpc-switch input:disabled+.dpc-track{opacity:.48}

@keyframes dpc-reveal{from{opacity:.5;transform:translateY(-3px)}to{opacity:1;transform:none}}
@keyframes dpc-orbit{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){
  .dpc .dpc-button,.dpc .dpc-track,.dpc .dpc-track::before,.dpc [role=tab],.dpc .dpc-bar-fill{transition:none}
  .dpc .dpc-dialog[open],.dpc .dpc-orb svg{animation:none}
}
@media (forced-colors:active){
  .dpc .dpc-block,.dpc .dpc-hero,.dpc .dpc-model,.dpc .dpc-reg[data-current=true],.dpc .dpc-orb{border:1px solid CanvasText}
  .dpc .dpc-hero::before{display:none}
  .dpc .dpc-orb{background:Canvas;color:CanvasText}
  .dpc .dpc-track{forced-color-adjust:none;background:Canvas;border:1px solid ButtonText}
  .dpc .dpc-track::before{background:ButtonText}
  .dpc .dpc-switch input:checked+.dpc-track{background:Highlight;border-color:Highlight}
  .dpc .dpc-switch input:checked+.dpc-track::before{background:HighlightText}
  .dpc .dpc-switch input:focus-visible+.dpc-track{outline-color:Highlight}
}
`

    async function api(path, options) {
      const response = await fetch(`/api/dsh-gpt-kit/${path}`, { credentials: 'same-origin', cache: 'no-store', ...options })
      if (response.status === 404) throw new Error('DISABLED')
      const data = await response.json().catch(() => null)
      if (!response.ok || data === null) throw new Error(data?.error || 'SETTINGS_UNAVAILABLE')
      return data
    }

    function button(label, onClick, { primary, quiet, danger, disabled, autoFocus, siwc } = {}) {
      const className = ['dpc-button', primary && 'dpc-primary', quiet && 'dpc-quiet', danger && 'dpc-danger'].filter(Boolean).join(' ')
      return h('button', { type: 'button', className, disabled, autoFocus, onClick, 'data-oai-siwc-button': siwc ? '' : undefined }, label)
    }
    const link = (text, href = usageUrl, pill = false, siwc = false) => h('a', {
      className: pill ? 'dpc-pill-link' : 'dpc-link', href, target: '_blank', rel: 'noopener noreferrer',
      'data-oai-siwc-button': siwc ? '' : undefined,
    }, text)
    const dot = () => h('span', { className: 'dpc-dot', 'aria-hidden': true })
    const orb = tone => h('span', { className: 'dpc-orb', 'data-tone': tone, 'aria-hidden': true },
      h('svg', { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', 'aria-hidden': true },
        h('circle', { cx: 12, cy: 12, r: 7.5, strokeDasharray: tone === 'idle' ? '2 4.5' : '14 6' }),
        h('circle', { cx: 12, cy: 12, r: 3.6 }),
        tone === 'idle' ? null : h('circle', { cx: 12, cy: 4.5, r: 1.45, fill: 'currentColor', stroke: 'none' })))
    const nonemptyText = value => typeof value === 'string' && value.length > 0
    const validRegistrationId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value)

    function SettingsIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5H9l-4.5 2v-5A7.5 7.5 0 0 1 11 4h2a7.5 7.5 0 0 1 7.5 7.5Z' }),
      h('path', { d: 'M9 10.5h6m-6 3h4' }))
    }

    function Switch({ id, label, describedBy, checked, disabled, onChange }) {
      return h('span', { className: 'dpc-switch' },
        h('input', { type: 'checkbox', role: 'switch', id, 'aria-label': label, 'aria-describedby': describedBy, checked: Boolean(checked),
          disabled, onChange: event => onChange(event.currentTarget.checked) }),
        h('span', { className: 'dpc-track', 'aria-hidden': true }))
    }

    function validModel(model) {
      return model && nonemptyText(model.id) && nonemptyText(model.name) && typeof model.visible === 'boolean' &&
        ['textInput', 'imageInput'].every(key => model[key] === undefined || typeof model[key] === 'boolean') &&
        (model.contextWindow === undefined || (Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0)) &&
        (model.reasoningDefaultEffort === undefined || nonemptyText(model.reasoningDefaultEffort)) &&
        (model.reasoning === undefined || (Array.isArray(model.reasoning) &&
          model.reasoning.every(effort => nonemptyText(effort?.id) && nonemptyText(effort?.name))))
    }

    function Dialog({ title, dismiss, children }) {
      const id = useId()
      const dialog = useRef(null)
      useEffect(() => {
        const element = dialog.current
        element.showModal()
        return () => element.close()
      }, [])
      return h('dialog', { ref: dialog, className: 'dpc-dialog', 'aria-labelledby': id, onCancel: event => {
        event.preventDefault()
        dismiss()
      } }, h('h3', { id }, title), children)
    }

    function Welcome({ t, acknowledge, canEnableTitles, busy, error }) {
      const dismiss = () => { if (!busy) void acknowledge() }
      return h(Dialog, { title: t('welcome'), dismiss },
        h('p', { className: 'dpc-muted' }, t('welcomeBody'), canEnableTitles ? ' ' + t('welcomeManage') : null),
        h('p', { className: 'dpc-muted' }, t('quota'), ' ', link(t('manage'))),
        error ? h('p', { className: 'dpc-error', role: 'alert' }, t(feedback[error] ?? 'unavailable')) : null,
        h('div', { className: 'dpc-actions' },
          button(t('gotIt'), dismiss, { primary: true, autoFocus: true, disabled: busy }),
          canEnableTitles ? button(t('enableTitles'), () => acknowledge(true), { quiet: true, disabled: busy }) : null))
    }

    function PrivacyPrompt({ t, approve, dismiss, openBrowser, disabled }) {
      return h(Dialog, { title: t('privacy'), dismiss },
        ...['privacyStorage', 'privacyAuthorization', 'privacyRequests', 'privacyControls'].map(key => (
          h('p', { key, className: 'dpc-muted' }, t(key))
        )),
        h('div', { className: 'dpc-actions' },
          button(t('cancelEdit'), dismiss, { quiet: true, autoFocus: true }),
          button(t(openBrowser ? 'signIn' : 'prepareLink'), approve, { primary: true, disabled, siwc: openBrowser })))
    }

    function AuthorizationPrompt({ t, url, cancel }) {
      const [copyState, setCopyState] = useState(null)
      const input = useRef(null)
      useEffect(() => {
        if (copyState !== 'manual') return
        input.current?.focus()
        input.current?.select()
      }, [copyState])

      async function copyLink() {
        try {
          await navigator.clipboard.writeText(url)
          setCopyState('copied')
        } catch {
          setCopyState('manual')
        }
      }

      return h('div', { className: 'dpc-stack' }, h('p', { role: 'status' }, t('waiting')),
        h('div', { className: 'dpc-actions' }, url ? button(t('copyLink'), copyLink, { primary: true }) : null,
          url ? link(t('opening'), url, false, true) : null, button(t('cancel'), cancel, { quiet: true })),
        copyState === 'copied' ? h('p', { role: 'status', className: 'dpc-muted' }, t('linkCopied')) : null,
        copyState === 'manual' ? h('div', { className: 'dpc-stack' }, h('p', { role: 'status', className: 'dpc-muted' }, t('copyManually')),
          h('input', { ref: input, className: 'dpc-field', 'aria-label': t('copyLink'), value: url,
            type: 'text', readOnly: true, autoComplete: 'off', spellCheck: false })) : null)
    }

    function AccountMenu({ t, name, disabled, children }) {
      const more = `${t('more')} · ${name}`
      const glyph = h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true },
        ...[5, 12, 19].map(cx => h('circle', { key: cx, cx, cy: 12, r: 1.65 })))
      if (disabled) return h('button', { className: 'dpc-button dpc-quiet dpc-menu-trigger', type: 'button', 'aria-label': more, disabled }, glyph)
      function close(menu) {
        menu.open = false
        menu.querySelector('summary')?.focus()
      }
      return h('details', { className: 'dpc-menu',
        onBlur: event => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
        },
        onKeyDown: event => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return
          event.stopPropagation()
          close(event.currentTarget)
        },
      }, h('summary', { className: 'dpc-button dpc-quiet dpc-menu-trigger', 'aria-label': more, title: t('more') }, glyph),
      h('div', { className: 'dpc-menu-body' },
        ...children.map(({ text, action, danger, siwc }) => button(t(text), event => {
          close(event.currentTarget.closest('details'))
          action()
        }, { danger, quiet: true, siwc }))))
    }

    function NicknameEditor({ t, account, act, cancel, disabled }) {
      const id = useId()
      const previous = account.nickname ?? ''
      const [nickname, setNickname] = useState(previous)
      return h('form', { className: 'dpc-edit', onSubmit: async event => {
        event.preventDefault()
        if (disabled || nickname.trim() === previous) return
        if (await act('rename', { id: account.id, connectionId: account.connectionId, nickname })) cancel()
      } }, h('label', { htmlFor: id }, h('strong', null, t('nickname'))),
      h('input', { id, type: 'text', className: 'dpc-field', dir: 'auto', value: nickname, maxLength: 48, autoFocus: true,
        autoComplete: 'off', spellCheck: false, disabled, placeholder: t('nicknamePlaceholder'), 'aria-describedby': id + '-help',
        onChange: event => setNickname(event.currentTarget.value) }),
      h('p', { id: id + '-help', className: 'dpc-muted' }, t('nicknameHelp')),
      h('div', { className: 'dpc-actions' },
        h('button', { className: 'dpc-button dpc-primary', type: 'submit', disabled: disabled || nickname.trim() === previous }, t('saveNickname')),
        button(t('cancelEdit'), cancel, { quiet: true, disabled })))
    }

    function Account({ t, data, active, act, disabled }) {
      const [editor, setEditor] = useState(null)
      const [consent, setConsent] = useState(null)
      const accountListTitle = useId()
      const removalTitle = useId()
      const state = active?.state ?? 'disconnected'
      const method = state === 'identity-only' ? 'enable-plan' : 'signin'
      const action = state === 'identity-only' ? 'allow' : active ? 'reconnect' : 'signIn'
      const authorization = ['signin', 'enable-plan', 'new-account'].includes(data.pending)
      const pendingFeedback = data.pending === 'signout' ? 'signingOut' : data.pending === 'remove' ? 'removalInProgress' : null
      const targetOf = account => ({ id: account?.id ?? null, connectionId: account?.connectionId ?? null })
      function requestAuthorization(method, account, openBrowser = true) {
        const target = method === 'new-account' ? {} : targetOf(account)
        setConsent({ method, target, openBrowser })
      }
      function authorize() {
        const { method, target, openBrowser } = consent
        setConsent(null)
        void act(method, { ...target, privacyAccepted: true }, { openBrowser })
      }
      const heroTone = authorization || state === 'connected' ? 'connected'
        : state === 'expired' || state === 'identity-only' || state === 'disconnect-pending' ? 'warn' : 'idle'

      function nameOf(account) {
        return account.nickname || `${account.email || t('unnamedAccount')} · ${account.id.slice(0, 8)}`
      }

      function accountRow(account) {
        const current = account.id === data.active
        const label = nameOf(account)
        const actionable = validRegistrationId(account.connectionId)
        const removing = account.state === 'removing'
        const revocationPending = account.state === 'disconnect-pending'
        const editing = editor?.id === account.id && editor?.connectionId === account.connectionId
        const change = kind => setEditor({ kind, id: account.id, connectionId: account.connectionId })
        const cancel = () => setEditor(null)
        return h('li', { key: account.id, className: 'dpc-reg', 'data-current': current ? 'true' : undefined },
          h('div', { className: 'dpc-account-row' },
            h('div', { className: 'dpc-identity' },
              h('div', { className: 'dpc-label-line' }, h('strong', { dir: 'auto' }, label),
                current ? h('span', { className: 'dpc-current' }, t('current')) : null),
              h('div', { className: 'dpc-model-meta dpc-identity-secondary' },
                account.nickname && account.email && account.email !== label ? h('span', { dir: 'auto' }, account.email) : null,
                h('span', { className: 'dpc-state', 'data-state': account.state, role: current ? 'status' : undefined }, dot(), t(account.state)))),
            h('div', { className: 'dpc-actions' },
              !current && !removing && !revocationPending ? button(t('choose'), () => act('select', { id: account.id }), { disabled }) : null,
              h(AccountMenu, { t, name: label, disabled: disabled || !actionable || Boolean(editing), children: [
                ...(!removing ? [{ text: 'rename', action: () => change('nickname') }] : []),
                ...(current && account.state === 'connected' ? [
                  { text: 'reconnect', action: () => requestAuthorization('signin', account), siwc: true },
                  { text: 'manualSignIn', action: () => requestAuthorization('signin', account, false), siwc: true },
                ] : []),
                ...(revocationPending ? [{ text: 'retryRevocation', action: () => act('signout', targetOf(account)) }]
                  : current && account.state !== 'disconnected' && !removing
                    ? [{ text: 'disconnect', action: () => act('signout', targetOf(account)) }] : []),
                { text: 'remove', action: () => change('remove'), danger: true },
              ] }))),
          editing && editor.kind === 'nickname' ? h(NicknameEditor, { t, account, act, disabled, cancel, key: account.connectionId }) : null,
          editing && editor.kind === 'remove' ? h('div', { className: 'dpc-edit', role: 'group', 'aria-labelledby': removalTitle },
            h('h3', { id: removalTitle }, t('removeTitle')), h('p', { className: 'dpc-muted' }, t('removeHelp')),
            h('div', { className: 'dpc-actions' }, button(t('keepAccount'), cancel, { disabled, autoFocus: true }),
              button(t('confirmRemove'), async () => {
                if (await act('remove', { id: account.id, connectionId: account.connectionId })) cancel()
              }, { disabled, danger: true }))) : null)
      }

      const activeName = active ? nameOf(active) : null

      return h('div', { className: 'dpc-stack' },
        consent ? h(PrivacyPrompt, { t, approve: authorize, dismiss: () => setConsent(null), openBrowser: consent.openBrowser, disabled }) : null,
        h('div', { className: 'dpc-hero', 'data-tone': heroTone },
          authorization ? h('div', { className: 'dpc-hero-id' }, orb('connected'),
            h('div', { className: 'dpc-stack', style: { flex: 1 } }, h(AuthorizationPrompt, { key: data.url, t, url: data.url, cancel: () => act('cancel') })))
            : pendingFeedback ? h('div', { className: 'dpc-hero-id' }, orb('idle'), h('p', { role: 'status' }, t(pendingFeedback)))
              : state === 'connected' && active ? h('div', { className: 'dpc-hero-main' },
                h('div', { className: 'dpc-hero-id' }, orb('connected'),
                  h('div', { style: { minWidth: 0 } },
                    h('div', { className: 'dpc-label-line' },
                      h('strong', { dir: 'auto', style: { fontSize: '15px' } }, activeName),
                      h('span', { className: 'dpc-badge', 'data-state': 'connected' }, dot(), t('connected'))),
                    active.nickname && active.email && active.email !== activeName
                      ? h('p', { className: 'dpc-muted', style: { fontSize: '12.5px', marginTop: '2px' }, dir: 'auto' }, active.email)
                      : h('p', { className: 'dpc-muted', style: { fontSize: '12.5px', marginTop: '2px' } }, t('connectedSub')))),
                h('div', { className: 'dpc-actions' }, link(t('manage'), usageUrl, true)))
                : h('div', { className: 'dpc-stack' },
                  h('div', { className: 'dpc-hero-id' }, orb(heroTone),
                    h('div', { style: { minWidth: 0 } },
                      h('h3', { className: 'dpc-state', role: 'status', 'data-state': state, style: { color: 'var(--ink)' } }, dot(), t(state)),
                      h('p', { className: 'dpc-muted', style: { fontSize: '13px', marginTop: '3px' } },
                        t(state === 'disconnect-pending' ? 'revocationHelp'
                          : state === 'identity-only' ? 'permissionHelp' : state === 'expired' ? 'reconnectHelp' : 'policy')))),
                  h('div', { className: 'dpc-actions' },
                    ...(state === 'disconnect-pending'
                      ? [button(t('retryRevocation'), () => act('signout', targetOf(active)), { primary: true, disabled })]
                      : [
                        button(t(action), () => requestAuthorization(method, active), { primary: true, disabled, siwc: true }),
                        button(t('manualSignIn'), () => requestAuthorization(method, active, false), { quiet: true, disabled, siwc: true }),
                      ])))),
        data.registrations.length ? h('section', { className: 'dpc-block dpc-account-list', 'aria-labelledby': accountListTitle },
          h('header', { className: 'dpc-row dpc-account-head' }, h('h3', { id: accountListTitle }, t('accounts')),
            button(t('add'), () => requestAuthorization('new-account'), { disabled, siwc: true })),
          h('ul', { className: 'dpc-list' }, ...data.registrations.map(accountRow))) : null)
    }

    function promptCacheHitRate(stats) {
      const cacheRead = Number(stats?.cacheReadTokens) || 0
      const totalPrompt = (Number(stats?.inputTokens) || 0) + cacheRead + (Number(stats?.cacheWriteTokens) || 0)
      return totalPrompt > 0 ? Math.min(100, Math.max(0, cacheRead / totalPrompt * 100)) : null
    }

    function UsageTrend({ t, days }) {
      const [selectedDate, setSelectedDate] = useState()
      const locale = t('usageDateLocale')
      const formatDate = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
      const plotWidth = days.length * 100
      const points = days.map(({ date, usage }, index) => {
        const calendarDate = new Date(date + 'T00:00:00Z')
        const rate = promptCacheHitRate(usage)
        return { date, usage, label: formatDate.format(calendarDate), day: calendarDate.getUTCDate(), rate,
          x: index * 100 + 50, y: rate === null ? null : 88 - rate * .8 }
      })
      const selected = points.find(point => point.date === selectedDate) ?? points.findLast(point => point.usage)
      const dayResult = point => point.rate !== null ? point.rate.toFixed(1) + '%'
        : t(point.usage ? 'usageDayNoTokens' : 'usageDayEmpty')
      let connected = false
      let path = ''
      for (const point of points) {
        if (point.y === null) { connected = false; continue }
        path += (connected ? 'L' : 'M') + point.x + ' ' + point.y + ' '
        connected = true
      }

      function selectFromPlot(event) {
        const { left, width } = event.currentTarget.getBoundingClientRect()
        if (!width) return
        const column = Math.floor((event.clientX - left) / width * points.length)
        const index = Math.min(points.length - 1, Math.max(0, column))
        setSelectedDate(points[index].date)
      }

      return h('div', { className: 'dpc-usage-trend', role: 'group', 'aria-label': t('usageTrend') },
        h('div', { className: 'dpc-trend-scale', 'aria-hidden': true }, ['100%', '50%', '0%'].map(label => h('span', { key: label }, label))),
        h('div', { className: 'dpc-trend-plot', 'aria-hidden': true, onClick: selectFromPlot },
          h('svg', { viewBox: '0 0 ' + plotWidth + ' 96', preserveAspectRatio: 'none', focusable: 'false' },
            h('path', { className: 'dpc-trend-grid', d: [8, 48, 88].map(y => 'M0 ' + y + 'H' + plotWidth).join(' ') }),
            h('path', { className: 'dpc-trend-guide', d: 'M' + selected.x + ' 8V88' }),
            h('path', { className: 'dpc-trend-line', d: path })),
          points.filter(point => point.y !== null).map(point => h('span', { key: point.date, className: 'dpc-trend-dot',
            'data-selected': point === selected, style: { left: point.x / plotWidth * 100 + '%', top: point.y / 96 * 100 + '%' } }))),
        h('div', { className: 'dpc-trend-dates', style: { gridTemplateColumns: 'repeat(' + days.length + ', minmax(0, 1fr))' } },
          points.map(point => h('button', { key: point.date, type: 'button', 'aria-pressed': point === selected, 'data-has-rate': point.rate !== null,
            'aria-label': point.label + ', ' + dayResult(point), onClick: () => setSelectedDate(point.date) },
            h('time', { dateTime: point.date }, point.day)))),
        h('output', { className: 'dpc-trend-detail', 'aria-live': 'polite' },
          h('time', { dateTime: selected.date }, selected.label),
          selected.rate === null ? h('span', null, dayResult(selected)) : h('strong', null, dayResult(selected)),
          selected.usage ? h('span', null, t('calls'), ' ', Number(selected.usage.calls).toLocaleString(locale)) : null))
    }

    function Usage({ t, data, active, refresh, act, disabled, openAccount }) {
      const [period, setPeriod] = useState('week')
      const usage = data.usage
      const stats = period === 'total' ? usage : usage?.[period]
      const fields = ['calls', 'cacheReadTokens', 'inputTokens', 'outputTokens', 'cacheWriteTokens', 'reasoningTokens']
      const hitRate = promptCacheHitRate(stats)
      const showTrend = period === 'week' && Array.isArray(usage?.daily) && usage.daily.some(day => day.usage)
      const totals = h('dl', { className: 'dpc-usage' }, fields.map(field =>
        h('div', { key: field }, h('dt', null, t(field)), h('dd', null, Number(stats?.[field] ?? 0).toLocaleString()))))
      return h('div', { className: 'dpc-stack' },
        usage ? h('div', { className: 'dpc-hero dpc-usage-card', 'data-tone': usage.paused ? 'warn' : 'connected' },
          h('div', { className: 'dpc-usage-periods', role: 'group', 'aria-label': t('usagePeriod') },
            usagePeriods.map(range => h('button', { key: range, type: 'button', 'aria-pressed': period === range,
              onClick: () => setPeriod(range) }, t(range)))),
          h('div', { className: 'dpc-hit-row' },
            h('div', null,
              h('p', { className: 'dpc-muted', style: { fontSize: '12.5px' } }, t('cacheHitRate'), showTrend ? ' · ' + t('week') : null),
              h('div', { className: 'dpc-hit-value', 'aria-live': 'polite' },
                hitRate === null ? '—' : hitRate.toFixed(1),
                hitRate === null ? null : h('span', { className: 'dpc-hit-unit' }, '%')),
              hitRate === null ? h('p', { className: 'dpc-muted', style: { fontSize: '12px', marginTop: '4px' } }, t('cacheHitEmpty')) : null),
            h('div', { className: 'dpc-actions' },
              link(t('manage'), usageUrl, true),
              usage.paused ? button(t('resume'), () => act('resume', {
                id: active?.id, connectionId: active?.connectionId,
              }), { disabled: disabled || !validRegistrationId(active?.connectionId) }) : null,
              button(t('refresh'), refresh))),
          usage.paused ? h('p', { role: 'status', className: 'dpc-badge', 'data-tone': 'warn', style: { justifySelf: 'start' } }, t('limited')) : null,
          showTrend ? h(UsageTrend, { key: active?.id, t, days: usage.daily }) : hitRate !== null ? h('div', { className: 'dpc-bar', 'aria-hidden': true },
            h('div', { className: 'dpc-bar-fill', style: { width: `${hitRate.toFixed(1)}%` } })) : null,
          showTrend ? h('div', { className: 'dpc-usage-summary' }, h('h3', null, t('usageWeekSummary')), totals) : totals,
          stats?.partial ? h('p', { className: 'dpc-foot' }, t('usagePartial')) : null,
          h('div', { className: 'dpc-row', style: { fontSize: '12px' } },
            h('span', { className: 'dpc-muted' }, t('local')),
            stats?.updatedAt ? h('span', { className: 'dpc-muted' }, t('updated'), ' ', new Date(stats.updatedAt).toLocaleString()) : null))
          : h('div', { className: 'dpc-hero dpc-usage-card', 'data-tone': 'idle' },
            h('div', { className: 'dpc-hero-id' }, orb('idle'),
              h('div', null, h('h3', null, t('usage')), h('p', { className: 'dpc-muted', style: { fontSize: '13px', marginTop: '3px' } }, t('usageConnect')))),
            h('div', { className: 'dpc-actions' }, button(t('openAccount'), openAccount, { primary: true }), link(t('manage')))),
        h('p', { className: 'dpc-foot' }, t('quota')))
    }

    function Models({ t, data, active, act, disabled, openAccount, refresh: refreshStatus }) {
      const switchId = useId() + '-automaticTitles'
      const hintId = switchId + '-help'
      return h('div', { className: 'dpc-stack' },
        h('div', { className: 'dpc-block dpc-settings-card' },
          h('div', { className: 'dpc-setting' },
            h('div', null, h('label', { htmlFor: switchId }, t('titleToggle')),
              h('p', { id: hintId, className: 'dpc-muted' }, t('titleHelp'))),
            h(Switch, { id: switchId, describedBy: hintId, checked: data.settings.automaticTitles, disabled,
              onChange: checked => { void act('configure', { settings: { automaticTitles: checked } }) } }))),
        h(Catalog, { key: `${active?.id}:${active?.connectionId}:${active?.state}`, t, active, act, disabled, openAccount, refreshStatus }))
    }

    function Catalog({ t, active, act, disabled, openAccount, refreshStatus }) {
      const [catalog, setCatalog] = useState({ phase: 'loading' })
      const request = useRef()
      const registrationId = active?.id
      const connectionId = active?.connectionId
      const connected = active?.state === 'connected'
      const compatible = validRegistrationId(registrationId) && validRegistrationId(connectionId)
      const load = useCallback(async (refresh = false) => {
        if (!connected || !compatible) return
        request.current?.abort()
        const controller = new AbortController()
        request.current = controller
        setCatalog({ phase: 'loading' })
        const params = new URLSearchParams({ registrationId, connectionId })
        if (refresh) params.set('refresh', '1')
        try {
          const result = await api('models?' + params, { signal: controller.signal })
          if (controller.signal.aborted) return
          if (!validRegistrationId(result?.registrationId) || !validRegistrationId(result?.connectionId) ||
              !Array.isArray(result?.models) || !result.models.every(validModel)) {
            setCatalog({ phase: 'error', message: 'modelInvalid' })
          } else if (result.registrationId !== registrationId || result.connectionId !== connectionId) {
            setCatalog({ phase: 'error', message: 'accountChanged' })
          } else {
            setCatalog({ phase: 'ready', models: result.models })
          }
        } catch (failure) {
          if (controller.signal.aborted) return
          const reauth = failure.message === 'REAUTH_REQUIRED'
          const changed = failure.message === 'ACCOUNT_CHANGED'
          setCatalog({ phase: 'error', message: reauth ? 'reconnectHelp' : changed ? 'accountChanged' : 'modelError' })
          if (reauth || changed) refreshStatus()
        }
      }, [connected, compatible, registrationId, connectionId, refreshStatus])
      useEffect(() => {
        void load()
        return () => request.current?.abort()
      }, [load])

      async function setVisibility(modelId, visible) {
        const next = await act('model-visibility', { registrationId, connectionId, modelId, visible })
        if (next?.active === registrationId && next.registrations.find(reg => reg.id === registrationId)?.connectionId === connectionId) {
          setCatalog(current => current.phase === 'ready' ? {
            ...current, models: current.models.map(model => model.id === modelId ? { ...model, visible } : model),
          } : current)
        }
      }

      const message = !connected ? (active?.state === 'expired' ? 'reconnectHelp' : active?.state === 'identity-only' ? 'modelConnect' : 'modelSignIn')
        : !compatible ? 'modelInvalid' : catalog.phase === 'loading' ? 'modelLoading'
          : catalog.phase === 'error' ? catalog.message : catalog.models.length === 0 ? 'noModels' : undefined
      const effortName = (effort, fallback) => Object.hasOwn(en, 'effort_' + effort) ? t('effort_' + effort) : fallback
      return h('div', { className: 'dpc-block' },
        h('div', { className: 'dpc-row' }, h('h3', null, t('availableModels')),
          connected ? button(t('refresh'), () => {
            refreshStatus()
            void load(true)
          }, { disabled }) : null),
        message ? h('div', { className: 'dpc-stack' }, h('p', { className: 'dpc-muted', role: 'status' }, t(message)),
          !connected || message === 'reconnectHelp' ? h('div', null, button(t('openAccount'), openAccount, { primary: true })) : null) : h('div', { className: 'dpc-stack', style: { gap: '10px' } },
          h('div', { className: 'dpc-row dpc-catalog-caption' },
            h('p', { className: 'dpc-muted' }, t('modelHelp')), h('span', { className: 'dpc-muted' }, t('showModel'))),
          h('ul', { className: 'dpc-models-list' }, catalog.models.map(model => {
            const capabilities = [model.textInput && t('text'), model.imageInput && t('image')].filter(Boolean)
            const reasoning = model.reasoning?.map(effort => {
              const name = effortName(effort.id, effort.name)
              return effort.id === model.reasoningDefaultEffort ? `${name} (${t('defaultEffort')})` : name
            }).join(' / ')
            return h('li', { className: 'dpc-model', key: model.id },
              h('div', { className: 'dpc-model-info' },
                h('div', { className: 'dpc-model-head' },
                  h('strong', { title: model.id }, model.name),
                  model.contextWindow ? h('span', { className: 'dpc-ctx-pill' }, `${model.contextWindow.toLocaleString()} ${t('context')}`) : null),
                capabilities.length ? h('div', { className: 'dpc-model-meta' }, capabilities.map(value => h('span', { key: value }, value))) : null,
                reasoning ? h('p', { className: 'dpc-model-effort' }, reasoning)
                  : model.reasoningDefaultEffort ? h('p', { className: 'dpc-model-effort' }, t('defaultReasoning'), ' · ', effortName(model.reasoningDefaultEffort, model.reasoningDefaultEffort)) : null),
              h(Switch, { checked: model.visible, disabled, label: `${t('showModel')} · ${model.name}`,
                onChange: checked => { void setVisibility(model.id, checked) } }))
          }))))
    }

    function Network({ t, data, act, disabled }) {
      const id = useId()
      const [value, setValue] = useState(data.settings.proxy)
      const [saved, setSaved] = useState(false)
      const dirty = value !== data.settings.proxy
      const networkResult = !dirty && ['NETWORK_OK', 'NETWORK_FAILED'].includes(data.outcome) ? data.outcome : null
      return h('form', { className: 'dpc-block', onSubmit: async event => {
        event.preventDefault()
        const updated = await act('configure', { settings: { proxy: value } })
        if (updated) { setValue(updated.settings.proxy); setSaved(true) }
      } }, h('label', { htmlFor: id }, h('strong', null, t('proxyLabel'))),
      h('p', { id: id + '-help', className: 'dpc-muted', style: { fontSize: '13px' } }, t('proxyHelp')),
      h('input', { id, className: 'dpc-field', value, placeholder: t('proxyPlaceholder'), maxLength: 500, autoComplete: 'off',
        spellCheck: false, 'aria-describedby': id + '-help', onChange: event => { setValue(event.target.value); setSaved(false) } }),
      h('div', { className: 'dpc-actions' }, h('button', { className: dirty ? 'dpc-button dpc-primary' : 'dpc-button', disabled: !dirty || disabled, type: 'submit' }, t('save')),
        button(t('check'), () => act('network-check'), { primary: !dirty, disabled: dirty || disabled }), saved && !dirty ? h('span', { role: 'status', className: 'dpc-muted', style: { fontSize: '13px' } }, t('saved')) : null),
      networkResult ? h('p', { className: 'dpc-network-result', role: 'status', 'data-state': networkResult === 'NETWORK_OK' ? 'ok' : 'failed' },
        h('span', { className: 'dpc-dot', 'aria-hidden': true }), t(feedback[networkResult])) : null)
    }

    function Settings({ t }) {
      const id = useId()
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [pane, setPane] = useState('account')
      const [busy, setBusy] = useState(false)
      const generation = useRef(0)
      const working = useRef(false)
      const refresh = useCallback(async signal => {
        const revision = ++generation.current
        try {
          const next = await api('status', { signal })
          if (revision !== generation.current) return
          setData(next)
        } catch (failure) {
          if (!signal?.aborted && revision === generation.current) setError(failure.message)
        }
      }, [])
      const refreshStatus = useCallback(() => { setError(null); void refresh() }, [refresh])
      useEffect(() => {
        const cancel = new AbortController()
        const refreshVisible = () => {
          if (document.visibilityState !== 'hidden') void refresh(cancel.signal)
        }
        refreshVisible()
        window.addEventListener('focus', refreshVisible)
        document.addEventListener('visibilitychange', refreshVisible)
        return () => {
          cancel.abort()
          window.removeEventListener('focus', refreshVisible)
          document.removeEventListener('visibilitychange', refreshVisible)
        }
      }, [refresh])
      useEffect(() => {
        if (pane !== 'usage') return
        const cancel = new AbortController()
        void refresh(cancel.signal)
        return () => cancel.abort()
      }, [pane, refresh])
      useEffect(() => {
        if (!data?.pending) return
        let disposed = false
        const cancel = new AbortController()
        let timer
        async function poll() {
          await refresh(cancel.signal)
          if (!disposed) timer = window.setTimeout(poll, 800)
        }
        timer = window.setTimeout(poll, 500)
        return () => { disposed = true; window.clearTimeout(timer); cancel.abort() }
      }, [data?.pending, refresh])

      async function act(action, details, { openBrowser = false } = {}) {
        if (working.current) return
        working.current = true
        setBusy(true)
        setError(null)
        ++generation.current
        try {
          const next = await api('action', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' },
            body: JSON.stringify({ action, ...details }) })
          ++generation.current
          setData(action === 'rename' ? { ...next, outcome: 'NICKNAME_SAVED' } : next)
          if (openBrowser && next.pending === action && next.url) window.open(next.url, '_blank', 'noopener,noreferrer')
          return next
        } catch (failure) {
          setError(failure.message)
          if (action === 'remove' || ['ACCOUNT_CHANGED', 'AUTHORIZATION_BUSY', 'REVOCATION_BUSY', 'REAUTH_REQUIRED'].includes(failure.message)) void refresh()
        }
        finally { working.current = false; setBusy(false) }
      }

      const active = data?.registrations.find(registration => registration.id === data.active)
      const result = data?.outcome
      const outcomeMessage = result && !['CONNECTED', 'NETWORK_OK', 'NETWORK_FAILED'].includes(result)
        ? (Object.hasOwn(feedback, result) ? feedback[result] : 'authorizationFailed') : null
      const disabled = busy || Boolean(data?.pending)
      const views = { account: Account, usage: Usage, models: Models, network: Network }
      function onTabKey(event, tab) {
        const index = tabs.indexOf(tab)
        const key = event.key
        const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1
          : key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : key === 'ArrowRight' ? (index + 1) % tabs.length : undefined
        if (next === undefined) return
        event.preventDefault()
        setPane(tabs[next])
        document.getElementById(id + '-' + tabs[next])?.focus()
      }
      return h('section', { className: 'dpc', 'aria-labelledby': id + '-title' }, h('style', null, styles),
        h('header', { className: 'dpc-top' },
          h('div', { className: 'dpc-brand' },
            h('h2', { id: id + '-title' }, t('nav')),
            h('span', { className: 'dpc-sub' }, t('subtitle'))),
          data ? h('div', { role: 'tablist', 'aria-label': t('nav') }, tabs.map(tab => h('button', { key: tab, id: id + '-' + tab, role: 'tab', type: 'button',
            'aria-selected': pane === tab, 'aria-controls': id + '-pane', tabIndex: pane === tab ? 0 : -1, onClick: () => setPane(tab), onKeyDown: event => onTabKey(event, tab) }, t(tab)))) : null),
        error ? h('p', { className: 'dpc-error', role: 'alert' }, t(feedback[error] ?? 'unavailable')) : null,
        !data && !error ? h('p', { role: 'status', className: 'dpc-muted' }, t('loading')) : null,
        data ? h('div', { id: id + '-pane', role: 'tabpanel', 'aria-labelledby': id + '-' + pane, className: 'dpc-stack' },
          active?.state === 'connected' && !data.welcomeSeen ? h(Welcome, {
            t, busy: disabled, error, canEnableTitles: validRegistrationId(active.connectionId) && !data.settings.automaticTitles,
            acknowledge: enableAutomaticTitles => act('welcome', { enableAutomaticTitles }),
          }) : null,
          h(views[pane], { t, data, active, act, disabled,
            openAccount: () => { setPane('account'); document.getElementById(id + '-account')?.focus() },
            refresh: refreshStatus }),
          !error && outcomeMessage ? h('p', { className: 'dpc-foot', role: 'status' }, t(outcomeMessage)) : null) : null)
    }

    function ConnectionHint({ t }) {
      return h('p', { className: 'dpc-setup-hint', style: {
        margin: 0, padding: '4px 0',
        color: 'var(--dsw-alias-label-secondary, currentColor)', fontSize: 13, lineHeight: 1.5,
      } }, t('connectHint'))
    }

    const composerStyles = `
.dpc-composer-usage{box-sizing:border-box;width:min(calc(100% - 16px),var(--dsh-composer-card-max-width,720px));margin-inline:auto;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px 12px;padding:8px 11px;border-radius:12px;background:var(--dsw-alias-bg-module-platform);border:1px solid var(--dsw-alias-border-l3,currentColor);color:var(--dsw-alias-label-secondary,currentColor);font-size:12px;line-height:1.4}
.dpc-composer-usage [role=status]{display:grid;gap:2px;min-width:0;overflow-wrap:anywhere}
.dpc-composer-usage strong{color:var(--dsw-alias-label-primary,currentColor);font-size:13px}
.dpc-composer-usage a{color:var(--dsw-alias-label-primary,currentColor);padding:4px 10px;border:1px solid currentColor;border-radius:999px;font-weight:600;text-decoration:none}
.dpc-composer-usage a:focus-visible{outline:2px solid currentColor;outline-offset:2px}
`

    function ComposerUsage({ t, running, phase, empty }) {
      const [usage, setUsage] = useState(null)
      useEffect(() => {
        const controller = new AbortController()
        let loading = false
        let timer
        async function refresh() {
          window.clearTimeout(timer)
          if (loading || document.visibilityState === 'hidden') return
          loading = true
          try {
            const result = await api('usage-limit', { signal: controller.signal })
            if (!controller.signal.aborted) {
              const { connected, paused } = result
              setUsage(previous => previous?.connected === connected && previous?.paused === paused ? previous : { connected, paused })
            }
          } catch { /* The next update will retry without hiding a known limit. */ }
          finally {
            loading = false
            if (!controller.signal.aborted) timer = window.setTimeout(refresh, 3_000)
          }
        }
        void refresh()
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        return () => {
          controller.abort()
          window.clearTimeout(timer)
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
        }
      }, [running, phase])
      if (!usage?.connected) return empty ? h(ConnectionHint, { t }) : null
      if (!usage.paused) return null
      return h('div', { className: 'dpc-composer-usage' },
        h('style', null, composerStyles),
        h('div', { role: 'status' }, h('strong', null, t('limitReached')), h('span', null, t('quota'))),
        link(t('manage')))
    }

    function ConversationPlan({ t, directory, session, input }) {
      const snapshot = useSyncExternalStore(directory.subscribe, directory.getSnapshot)
      const empty = snapshot.status === 'ready' && !snapshot.groups.some(group => group.models.length)
      if (snapshot.current?.provider === 'chatgpt-plan') {
        return h(ComposerUsage, { t, empty, running: session?.running, phase: input?.phase })
      }
      return empty ? h(ConnectionHint, { t }) : null
    }

    function UsageMenu({ t, directory, dismiss }) {
      const snapshot = useSyncExternalStore(directory.subscribe, directory.getSnapshot)
      return snapshot.current?.provider === 'chatgpt-plan'
        ? h('button', { type: 'button', role: 'menuitem', style: { padding: '7px 9px', textAlign: 'left' }, onClick: () => {
          dismiss()
          window.open(usageUrl, '_blank', 'noopener,noreferrer')
        } }, t('manage')) : null
    }

    const exports = {
      name: 'dsh-gpt-kit-client', inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(namespace, { en, zh }))
        const t = ctx.locale.bind(namespace)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'dsh-plan-connect', order: 16, locale: namespace, label: () => t('nav'), inject: () => ({ t }),
        }, Settings))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: 'dsh-plan-connect',
        }, SettingsIcon))
        ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
          name: 'settings.models.footer', id: 'dsh-plan-connect', inject: () => ({ t }),
        }, ConnectionHint))
        ctx.inject(['modelDirectories'], scope => {
          const directory = sessionId => ({ t, directory: scope.modelDirectories.directoryFor(sessionId).store })
          scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
            name: 'conversation.input.model.options', id: 'dsh-plan-usage', order: 30, locale: namespace, inject: directory,
          }, UsageMenu))
          scope.slots.inject('conversation.input.dock', () => scope.slots.register({
            name: 'conversation.input.dock', id: 'dsh-plan-setup', order: 30, locale: namespace, inject: directory,
          }, ConversationPlan))
        })
      },
    }
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    return exports
  },
})
