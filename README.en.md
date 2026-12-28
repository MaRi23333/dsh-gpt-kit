<p align="center">
  <img src="assets/readme/hero.svg" width="100%" alt="dsh-gpt-kit — Use your ChatGPT subscription in DeepSeek Harness on Windows" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#accounts-and-models">Accounts &amp; Models</a> · <a href="#usage-and-prompt-caching">Usage &amp; Cache</a> · <a href="#install-and-connect">Install</a> · <a href="#usage-terms-and-privacy">Privacy &amp; Notice</a>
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

> This unofficial, community-maintained plugin connects your own ChatGPT subscription to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) on Windows through OpenAI’s **Sign in with ChatGPT**. No API key is required. You can manage workspaces separately and track prompt cache hits in long conversations.

- **Official browser OAuth, no API key**: Sign in with ChatGPT via loopback PKCE directly in your default browser or copy the authorization link to another browser on the same device.
- **Isolated accounts & workspaces**: Give personal and work spaces separate nicknames even under the same email, with credentials encrypted per Windows user via DPAPI.
- **Prompt caching & 7-day history**: Maintains stable cache keys and `session_id` across turns and compactions, paired with a daily local cache hit rate chart in Settings.
- **Native DSH workflow support**: Includes model picker badges and visibility filters, tool calls, image input, reasoning effort controls, automatic context compaction, manual `/compact`, DSH `web_search`, and opt-in automatic titles.

## Accounts and models

Go to **Settings → ChatGPT → Account** to add an account or workspace. Give your personal and work connections separate nicknames—even if they share the same email address—and switch between them anytime. The header highlights the active connection.

![Account page in Simplified Chinese showing two workspaces and the connection in use](docs/images/accounts-demo.png)

*The account screenshot uses a fictional email address and two example workspaces.*

- **Choose and filter models.** Look for the **ChatGPT subscription** badge in the model picker. Hide models you rarely use under **Models**; existing conversations can keep using a hidden model. Image input and reasoning effort options depend on the model and your account permissions.
- **Long conversations and tools.** Subscription models support DSH tool calls, automatic context compaction, and manual `/compact`. Web searches use the `web_search` service configured in DSH and respect the current conversation’s permissions.
- **Opt-in automatic titles.** Enable **Automatic titles** under **Models** to let DSH use your subscription to title conversations you submitted.

## Usage and prompt caching

Long conversations and multi-step tool calls often send the same context prefix more than once. `dsh-gpt-kit` keeps the cache key and session identifier stable across turns and context compactions so repeated context reads from cache whenever possible.

Open **Settings → ChatGPT → Usage** to inspect **Today**, **Last 7 days**, or **All time** totals for completed requests, cached input tokens, uncached input, output, and reasoning tokens. Under **Last 7 days**, click a point on the trend line or a date below it to inspect that day’s hit rate and completed requests. Days without records appear as gaps.

![Seven-day cache hit rate chart in Simplified Chinese, with November 25 selected and the weekly totals below](docs/images/usage.png)

*Real 7-day local sample: 306 completed requests with a 94.7% prompt cache hit rate (38,715,904 cached input tokens). On November 25, the selected day, 8 requests completed with an 86.0% hit rate.*

This view tracks requests made through the plugin on this device. When you reach a subscription limit, open ChatGPT usage settings from the chat composer. The same link is available in the Usage tab. [ChatGPT usage settings](https://chatgpt.com/settings/usage)

The plugin pauses requests for an account when OpenAI explicitly reports that its subscription usage limit was reached. Other rate limits display `HTTP 429`. You can send another message or retry manually.

## Install and connect

GPT Kit `0.1.4` supports DSH `0.2.2-rc.5` and `0.3.0-rc.2` on Windows and has passed host compatibility checks on `0.3.0-rc.4`. This version also adapts to the DSH 0.4.0-rc.1 host APIs. Subscription inference requires an eligible ChatGPT Plus or Pro account. Install from GitHub using the `dsh` command included with DSH Desktop. [OpenAI plan eligibility](https://developers.openai.com/siwc/quickstart)

```powershell
dsh plugin --profile desktop add github:MaRi23333/dsh-gpt-kit
```

> [!TIP]
> Desktop and Web use separate plugin profiles, and a globally installed npm `dsh` CLI cannot manage the `desktop` profile. If the desktop `dsh` command is not on your `PATH`, install it from DSH Desktop via **Manage dsh Command… → Install** first.

1. Fully quit DSH Desktop from the app menu or system tray (**Quit**) and reopen it (closing the window alone may only hide the app), then open **Settings → ChatGPT → Account**.
2. Select **Continue with ChatGPT**, review and confirm the privacy notice, then choose your account and workspace in the browser. To sign in with another browser on the same computer, select **Use another browser**, confirm the notice, and copy the authorization link.
3. Return to your conversation and select a model with the **ChatGPT subscription** badge in the model picker.

If you need a proxy, go to **Settings → ChatGPT → Network** to configure an HTTP or HTTPS proxy for the plugin’s OpenAI requests and test connectivity. The sign-in browser uses its own network settings.

## Usage terms and privacy

Use your own ChatGPT subscription in a Windows DSH Desktop instance you control over the local loopback connection. Supported requests include chat, tool continuations, in-session automatic compaction, and manual `/compact`. Automatic titles are off by default. DSH remote access, LAN browsers, shared guests, third-party messaging, separate subagents, scheduled jobs, and direct calls to the general LLM interface are outside the supported scope. After a turn ends, a job completion notice does not start a subscription request on its own. Queued messages with a recorded local origin can continue with your next local prompt after restart. Resubmit older queued messages from the local interface if their origin cannot be verified. [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/)

- **Stored on this device.** DSH stores a random installation identifier, account registrations, authorization tokens, nicknames, local usage counts, and model preferences. Windows Data Protection API (DPAPI) encrypts account information and authorization tokens for the current Windows user. Accounts and workspaces are stored separately.
- **Sent to OpenAI.** The plugin uses the random installation identifier to sign in with OpenAI. Signing in again under an existing registration can include that account’s ID token. Subscription-model requests send system prompts, conversation context, included images, tool definitions, tool calls, and tool results to OpenAI. Offloaded images are represented by fixed placeholder text. DSH manages conversation history, attachments, and search services. [OpenAI Privacy Policy](https://openai.com/policies/privacy-policy/)
- **Disconnect or remove an account.** **Disconnect** immediately disables the local connection and attempts to revoke the remote session. While revocation is pending, an encrypted refresh token stays on the device for retry. **Remove account** clears the registration, tokens, nickname, local usage, and model preferences from this device. The Account page shows revocation status.

## License and notice

Licensed under [Apache-2.0](LICENSE).

> [!IMPORTANT]
> **Unofficial project, trademarks, and account use**
>
> `dsh-gpt-kit` is an independent community project with no affiliation with OpenAI, DeepSeek, or the DeepSeek Harness maintainers. The project claims no specific permission from these parties for the plugin or its name, and no endorsement or sponsorship. GPT, ChatGPT, OpenAI, DeepSeek, DeepSeek Harness, and related trademarks belong to their respective owners.
>
> The plugin uses your own ChatGPT account and subscription, subject to OpenAI’s terms. OpenAI determines account eligibility, model availability, regional availability, and usage limits. For plugin issues, contact the [project maintainers](https://github.com/MaRi23333/dsh-gpt-kit/issues). For subscription or billing questions, contact [OpenAI Support](https://help.openai.com/).
