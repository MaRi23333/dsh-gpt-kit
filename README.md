<p align="center">
  <img src="assets/readme/hero.svg" width="100%" alt="dsh-gpt-kit — 在 DeepSeek Harness 中直连自己的 ChatGPT 订阅" />
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#账号与模型">账号与模型</a> · <a href="#用量与提示词缓存">用量与缓存</a> · <a href="#安装与首次连接">安装</a> · <a href="#使用范围与隐私">隐私与声明</a>
</p>

<p align="center">
  <a href="https://github.com/MaRi23333/dsh-gpt-kit/actions/workflows/ci.yml"><img src="assets/readme/ci.svg" alt="CI: Windows" /></a>
  <img src="assets/readme/host.svg" alt="DSH: 0.2.2-rc.5 / 0.3.0-rc.2" />
  <a href="LICENSE"><img src="assets/readme/license.svg" alt="License: Apache-2.0" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Anthropic-Boycott-c82026.svg?style=flat&amp;labelColor=404040" alt="Anthropic | Boycott" />
  <img src="https://img.shields.io/badge/Claude-Not%20Welcome-c82026.svg?style=flat-square&amp;labelColor=404040" alt="Claude | Not Welcome" />
  <img src="https://img.shields.io/badge/AI%20Research-Freedom%20First-168039.svg?style=flat-square&amp;labelColor=404040" alt="AI Research | Freedom First" />
</p>

> 这是一个社区维护的非官方插件。在 Windows 版 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）中，通过 OpenAI 提供的 **Sign in with ChatGPT** 连接自己的 ChatGPT 订阅，免 API Key。你可以分开管理多个工作区，也能查看长对话的提示词缓存命中率。

- **官方浏览器授权，免 API Key**：通过 OpenAI Sign in with ChatGPT（回环 PKCE）登录，支持本机浏览器直接授权或复制链接到其他浏览器完成。
- **多账号与工作区隔离**：同一邮箱下的个人与项目空间可分别命名、独立保存，凭据由 Windows DPAPI 为当前用户加密。
- **长对话提示词缓存与 7 天轨迹**：同会话自动保持稳定缓存键与 `session_id`，并在设置页按日追踪本机提示词缓存命中率与 Token 统计。
- **原生融入 DSH 工作流**：支持模型选择器角标与显示筛选、工具调用、图片输入、推理档位、自动上下文压缩、手动 `/compact`、宿主 `web_search` 与按需开启的自动标题。

## 账号与模型

在 **设置 → ChatGPT → 账号** 添加自己的账号或工作区。即使使用同一邮箱，也可以为个人与工作连接分别起名并随时切换，页面顶部会清楚标出当前使用的连接。

![ChatGPT 账号页，显示个人工作区和项目工作区，以及当前连接](docs/images/accounts-demo.png)

*账号页使用虚构邮箱与两个示例工作区。*

- **选择与筛选模型。** 模型选择器用「ChatGPT 订阅」角标标出可用模型。可在「模型与能力」中隐藏不常用模型；隐藏后，已选用该模型的旧会话仍可继续。图片输入与推理档位取决于具体模型及账号权限。
- **长对话与工具调用。** 订阅模型完整支持 DSH 的工具调用、自动上下文压缩和手动 `/compact`。联网搜索沿用 DSH 已配置的 `web_search` 服务与当前会话的权限。
- **按需开启自动标题。** 在「模型与能力」中明确开启后，DSH 可以使用当前订阅为本人提交的会话生成标题。

## 用量与提示词缓存

长对话和连续工具调用经常会重复发送相同的上下文前缀。`dsh-gpt-kit` 会为同一会话与压缩流程保持稳定的缓存键和会话标识，让多轮输入尽可能直接命中缓存。

打开 **设置 → ChatGPT → 用量**，可按账号查看 **今日**、**近 7 天** 或 **总计** 的已完成请求数、缓存读取量、未缓存输入、输出与推理 Token。在「近 7 天」视图中，点选折线图上的节点或下方日期即可查看当天的命中率与请求数，无记录的日期留空。

![近 7 天缓存命中率折线图，选中 11 月 25 日，下方显示 7 天汇总](docs/images/usage.png)

*实机 7 天记录：共完成 306 次请求，缓存命中率 94.7%（累计缓存读取 38,715,904 Token）。图中选中的 11 月 25 日完成 8 次请求，当日命中率 86.0%。*

页面统计这台设备上经由本插件发出的请求。触及订阅限额时，可直接从对话输入区打开 ChatGPT 用量设置。设置页「用量」也有相同入口。 [ChatGPT 用量设置](https://chatgpt.com/settings/usage)

OpenAI 明确返回订阅额度耗尽时，本插件会暂停该账号的请求。普通限流会显示 `HTTP 429`，可以直接发下一条消息或手动重试。

## 安装与首次连接

GPT Kit `0.1.4` 支持 Windows 版 DSH `0.2.2-rc.5` 和 `0.3.0-rc.2`，并经 `0.3.0-rc.4` 宿主兼容性检查。本版也适配 DSH 0.4.0-rc.1 的宿主接口。连接订阅推理需要符合条件的 ChatGPT Plus 或 Pro 账号。使用桌面端配套的 `dsh` 命令从 GitHub 安装。 [OpenAI 订阅资格说明](https://developers.openai.com/siwc/quickstart)

```powershell
dsh plugin --profile desktop add github:MaRi23333/dsh-gpt-kit
```

> [!TIP]
> 桌面端与 Web 端使用独立的插件 profile；通过 npm 全局安装的 `dsh` CLI 无法管理 `desktop` profile。若终端尚无桌面配套 `dsh` 命令，请在 DSH 桌面端菜单中执行 **Manage dsh Command… → Install** 后再运行上述命令。

1. 通过应用菜单或系统托盘的 **Quit / 退出** 完整重启 DSH 桌面端（仅关闭窗口可能只是隐藏应用），打开 **设置 → ChatGPT → 账号**。
2. 点击 **使用 ChatGPT 继续**，阅读隐私说明并确认，在浏览器中选择账号和工作区完成授权。也可以选择 **换个浏览器授权**，确认后复制授权链接到同一台电脑的其他浏览器中打开。
3. 回到对话，在模型选择器中选择带 **ChatGPT 订阅** 角标的模型即可开始使用。

如需代理，可在 **设置 → ChatGPT → 网络** 为本插件的 OpenAI 请求单独配置 HTTP 或 HTTPS 代理并检测连通性；登录用的浏览器沿用其自身网络设置。

## 使用范围与隐私

请在自己控制的 Windows 版 DSH 桌面端通过本机回环连接使用本人的 ChatGPT 订阅。支持本人提交的对话及其工具续跑、自动压缩，以及本人执行的 `/compact`。自动标题默认关闭。DSH 远程访问（`remote-access`）、局域网网页、分享访客、第三方消息、独立子代理、定时任务和插件直接调用通用 LLM 接口都不在支持范围内。回合已经结束时，后台作业完成通知不会独立启动订阅请求。新版记录的待发消息可在重启后随本人新输入接续。较早版本的待发消息如无法确认来源，需从本机界面重新提交。 [Sign in with ChatGPT 条款](https://openai.com/policies/sign-in-with-chatgpt-terms/)

- **本机保存。** DSH 在本地保存随机安装标识、账号注册、授权令牌、账号备注、本机用量计数与模型偏好。账号信息与授权令牌由 Windows 当前用户的 DPAPI 加密，每个账号或工作区分别保存。
- **发送给 OpenAI 的内容。** 插件把随机安装标识用于 OpenAI 登录，已有注册重新登录时可能向 OpenAI 提供该账号的 ID 令牌。使用订阅模型会向 OpenAI 发送该请求的系统提示、会话上下文、附带图片、工具定义、调用与结果。已卸载图片使用固定提示文字替代。会话记录、附件与搜索服务由 DSH 管理。 [OpenAI 隐私政策](https://openai.com/policies/privacy-policy/)
- **断开或移除。** 选择 **断开** 会立即停用本机连接，并尝试撤销远端会话。撤销暂未完成时，本机仅为重试保留加密的刷新令牌。选择 **移除** 会清除本设备上的账号注册、令牌、备注、用量与模型偏好。远端撤销次序和状态显示在账号页。

## 许可证与声明

代码采用 [Apache-2.0 许可证](LICENSE)。

> [!IMPORTANT]
> **非官方项目、商标与账号使用声明**
>
> `dsh-gpt-kit` 由社区独立开发和维护，与 OpenAI、DeepSeek 及 DeepSeek Harness 维护者均无隶属关系。本项目不主张已获得上述各方对插件或其名称的个别许可、背书或赞助。GPT、ChatGPT、OpenAI、DeepSeek、DeepSeek Harness 等名称和商标归各自权利人所有。
>
> 插件使用你自己的 ChatGPT 账号和订阅。账号资格、可用模型、地区和用量限制由 OpenAI 决定，使用时须遵守其服务条款。插件问题可向[项目维护者反馈](https://github.com/MaRi23333/dsh-gpt-kit/issues)，订阅和账单问题请联系 [OpenAI 支持](https://help.openai.com/)。
