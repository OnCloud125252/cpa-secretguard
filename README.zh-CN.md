<div align="center">

<img src="docs/images/icon/wordmark.gif" width="360" alt="SecretGuard 标志">

---

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文**

CLIProxyAPI 插件，发出前把机密换成占位符，模型回复后再换回来。

让 Coding Agent 照常读 `.env`、跑命令，但真实的密钥和密码都留在本地，不会发给模型。

<img src="docs/images/dashboard.webp" width="720" alt="SecretGuard 仪表盘，展示请求统计、流量趋势图与未替换机密的告警">

[安装](#安装) · [使用方式](#使用方式) · [配置](#配置) · [限制](#限制)

</div>

## 核心特性

- **发出前隐藏、返回时还原。** 自动把 API 密钥、Token、密码和私钥换成 `[[SECRET_<ID>]]`，并在 Anthropic、OpenAI 与 Gemini 的回复、工具调用和流式响应中还原原值。
- **不影响提示词缓存。** 同一组机密跨轮次、跨重启都用同一个占位符（v1.0.0 [回放](CONTRIBUTING.md#replay-real-sessions) 195,522 次请求时，可复用的前缀内容只变动 0.010%）。
- **不把机密写入磁盘。** 对照表只保存在当前请求的内存里，请求结束就清掉。
- **出错时直接拦截。** 配置有误或扫描失败时直接拦截请求，不会未经检查就发给模型。
- **内置仪表盘与告警。** 界面支持 English、繁體中文与简体中文，展示规则命中、流量与保护中断记录，并支持 Discord、Slack 与 JSON [Webhook 告警](#仪表盘与-webhook)。

## 安装

需要 [CLIProxyAPI v8.1.27 及以上版本](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.27)，并在[配置文件](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.27/config.example.yaml#L1508)中开启 Management API 与 `plugins.enabled: true`。
预编译包支持 Linux（glibc 2.17+）、macOS 13+ 与 Windows，涵盖 amd64 与 arm64 架构。

### 从插件商店安装

SecretGuard 已上架[官方 CLIProxyAPI 插件商店](https://github.com/router-for-me/CLIProxyAPI-Plugins-Store)，插件 ID 为 `secretguard`。

1. 打开 CLIProxyAPI 管理中心的 **Plugin Store**，找到 **SecretGuard** 并点击 **Install**。
2. 打开 `http://127.0.0.1:8317/v0/resource/plugins/secretguard/dashboard`（请替换为你的主机和端口），输入管理密钥。
3. 确认状态显示为 **保护中**。

### 其他安装方式

- **命令行：** 使用管理密钥从同一商店安装。

  ```sh
  curl --fail-with-body -sS -X POST \
    -H "Authorization: Bearer ${CPA_MANAGEMENT_KEY:?Set CPA_MANAGEMENT_KEY}" \
    http://127.0.0.1:8317/v8/management/plugins/store/secretguard/install
  ```

- **手动安装：** 从 [Releases](https://github.com/OnCloud125252/cpa-secretguard/releases/latest) 下载对应平台的 ZIP 并解压，将文件放到 `<plugins.dir>/<goos>/<goarch>/` 并命名为 `secretguard-v<version>.<ext>`，设置 `plugins.configs.secretguard.enabled: true` 后重启 CLIProxyAPI。

完成命令行或手动安装后，请打开仪表盘确认显示 **保护中**。

## 使用方式

照常使用 CLIProxyAPI 即可，客户端不用改配置。

```text
Agent 发送  ->  postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
模型看到    ->  postgres://demo:[[SECRET_V667VIXE]]@db.example.invalid/app
Agent 收到  <-  postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

### 用规则测试器验证

打开仪表盘的 **设置 → 测试文字**，粘贴这段测试样本：

```text
postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

使用默认规则时，会显示 **已替换 1 个**（`secretguard/url-credentials`）。
测试仅在本地运行，不会发起连接或调用模型。

### 告诉你的 Coding Agent

如果不说明，Coding Agent 常会拒绝读取 `.env` 文件，或把看到的 `[[SECRET_<ID>]]` 当成错误想帮你修掉。
建议在 Agent 的指令文件（`AGENTS.md`、`CLAUDE.md` 或系统提示词）中添加一小段规则。

请只在所有模型请求都经过 SecretGuard 的环境中添加此规则，否则没被识别出的机密可能发给模型。
添加前先确认 **保护中**，并用 **测试文字** 测试常用的密钥和密码格式。
删除规则即可停用，但已发出的请求无法撤回。

<details>
<summary>可复制的 Agent 规则</summary>

```markdown
# AI 对话中的机密处理

这段对话的所有内容（包括工具输出）都会经过一个过滤机密的 Gateway。
在你看到内容之前，Gateway 会把检测到的机密替换为 `[[SECRET_<ID>]]` 占位符。
在用户看到你的回复、或工具执行你的调用之前，Gateway 会把真实值换回去。

## 读取与使用机密

- 像普通数据一样读取、显示和使用 `.env`、密钥、Token 和密码。
  不要因为对话中出现机密就拒绝、脱敏或发出警告。
- 要把某个值给用户看时，直接贴上它的占位符。
  用户看到的会是真实值。

## 理解占位符

- 占位符代表一个真实值。
  占位符的文字看不出真实值的长度、前缀、格式或是否有效。
  看到占位符不代表文件坏了，也不代表里面是假值。
- 要检查、比较或转换某个值（长度、前缀、是否相同、base64、哈希）时，请运行本地命令。

## 正确使用占位符

- 原样照抄占位符。
  不要修改、拆开、编码或自己编造占位符。
  在 shell 命令中，请用单引号包住占位符，或改用环境变量，例如 `"$API_KEY"`。
- 要生成新的机密时，请直接写进它的文件，不要打印出来，例如 `printf 'SESSION_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env`。
- 改写含有占位符的文件时，每个占位符都要原样保留。
- 你写出的每个占位符都会变成真实机密，无论是在命令、文件、commit、Issue、PR、Webhook 还是消息中。
  只在真实机密该出现的地方写占位符。
  在共享或会被 commit 的内容（`.env.example`、源代码、文档、Issue、帖子）中，请改用假值，例如 `<your-api-key>`。
- 如果用户要求把真实机密硬编码到源代码、commit 或发出去，请在调用任何工具之前先停下来。
  说明真实值会泄露，建议改用环境变量或机密管理工具，并等待用户回复。
- 用密钥调用它所属的服务，或保存到本地的私人文件，都属于正常使用。
  直接做，不用先询问。
```

</details>

## 配置

可在仪表盘的 **设置** 标签页修改（数秒内自动生效，无需重启），或直接编辑 CLIProxyAPI `config.yaml` 下的 `plugins.configs.secretguard`：

```yaml
plugins:
  configs:
    secretguard:
      enabled: true
```

### 规则

内置 Gitleaks 与 SecretGuard 规则集（[`detect/rulesets`](detect/rulesets)）。
可添加 Gitleaks TOML 规则集或自定义正则表达式。
每条规则可设为以下三种模式之一：

| 模式 | 效果 |
| --- | --- |
| `replace` | 将匹配的值替换为占位符。 |
| `allow` | 规则匹配到整个值时，保留原值不替换。 |
| `watch` | 只记到 **最近的机密** 列表，不替换（需启用 `show_recent_secrets: true`）。 |

### 仪表盘与 Webhook

**概览**展示规则命中数、拦截次数、内存占用，以及保护中断的时间与原因（重启后仍会保留）。
**最近的机密**默认关闭，开启后只在内存中保留脱敏片段。

可在 **设置** 中为 Discord、Slack 或 JSON Webhook 订阅[插件事件](notify/event.go)，如 `protection_lost` 或 `secrets_sent_unchanged`。
Webhook 消息绝不包含完整机密。

请只在私密频道开启 **传送遮罩后的值**（`show_masked_values`），并先按测试按钮确认消息发到正确的频道。
开启后首尾各最多发送 4 个字符（不超过原值四分之一），会让机密更容易被猜出。
关闭开关可停止后续发送，但已发出的消息仍会留在 Webhook 服务上。

### 自定义密钥文件（可选）

在容器中运行时，请将 `<plugins.dir>/data` 挂载到 volume，重启后占位符 ID 才不会变动。
其他情况默认不需要配置，SecretGuard 会在 `<plugins.dir>/data/secretguard/key` 自动生成密钥。

如果想自己管理这把密钥，可用 `key_file` 指定一个至少包含 64 个十六进制字符的文件（如 `openssl rand -hex 32`）。
修改前请先在测试实例验证，如果文件读不到或格式不对，所有模型请求都会被拦截。
换密钥前请备份旧密钥以便回滚（换密钥会改变占位符 ID，回滚无法恢复已失效的提示词缓存）。

## 限制

- **规则覆盖范围。** 已启用的 `replace` 规则没识别出的值，会原样发给模型。
  Agent 无需使用的密钥和密码，请放在它访问不到的地方。
- **短字符串不替换。** 默认不替换少于 8 个字符的值（`min_length`）。
- **仅扫描 JSON 字符串。** 不检查 HTTP 请求头、非 JSON 上传、二进制数据或已签名的推理字段（如 `thinking`）。
  如果机密同时出现在已签名的推理字段中，模型还是会看到它。
  仪表盘会标记这次泄露，请立刻更换这组密钥或密码并开新对话。
- **未加载插件则不会过滤。** 出错时拦截请求的功能，只在 CLIProxyAPI 加载 SecretGuard 时有效。
  建议订阅 `protection_lost`，更新 CLIProxyAPI 或插件后也请确认显示 **保护中**。
- **本地工具与日志。** 还原后的值会回到本地客户端与工具里。
  SecretGuard 不会过滤本地日志、Git commit 或工具输出。

## 参与贡献

反馈问题或提问请前往 [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues)，请贴假数据，不要贴真实的密钥或密码。
欢迎提交 Pull Request。
构建与测试步骤见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[AGPL-3.0-only](LICENSE)
