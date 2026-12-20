<div align="center">

# SecretGuard

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文**

CLIProxyAPI 插件，会把模型 API 请求中的机密替换为稳定的占位符，并在响应中还原。

可在[官方 CLIProxyAPI 插件商店](https://github.com/router-for-me/CLIProxyAPI-Plugins-Store)获取。

<img src="docs/images/dashboard.webp" width="720" alt="SecretGuard 仪表盘，显示示例请求数、流量图表，以及机密未经替换就发出的警告">

[安装](#安装) · [使用方法](#使用方法) · [占位符密钥](#占位符密钥) · [为什么选择 SecretGuard](#为什么选择-secretguard)

</div>

本页是简明指南。
提示缓存测试结果、规则、监控与 webhook 的完整说明，请参阅 [English](README.md) 或 [繁體中文](README.zh-TW.md) 文档。
下文中的界面名称使用英文界面的名称。

## 安装

请使用 [CLIProxyAPI v8.1.27 或更高版本](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.27)。
在 [CLIProxyAPI 配置](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.27/config.example.yaml#L1508)中启用 Management API，并设置 `plugins.enabled: true`。
发布版本支持 amd64 与 arm64 架构的 Linux、macOS 与 Windows。
macOS 版本需要 macOS 13 或更高版本。
Linux 版本需要 glibc 2.17 或更高版本。

**安装后会立即启用插件。** 无效的设置可能会阻止流量。
请先备份 CLIProxyAPI 配置，并在测试环境中安装。
如需撤销新的安装，请在管理中心卸载 SecretGuard。
卸载会删除插件的设置，新的请求也不再受到保护。
已发出的请求无法撤销。

1. 在 CLIProxyAPI 管理中心打开 **Plugin Store**。
2. 找到 SecretGuard，然后选择 **Install**。
   商店使用的插件 ID 是 `secretguard`。
3. 打开[仪表盘](http://127.0.0.1:8317/v0/resource/plugins/secretguard/dashboard)，然后输入管理密钥。
4. 确认仪表盘显示 **保护中**。

也可以用命令行从同一个商店安装。
此命令使用默认的本地地址，以及 `CPA_MANAGEMENT_KEY` 中的 CLIProxyAPI 管理密钥。

```sh
curl --fail-with-body --silent --show-error --request POST \
  --header "Authorization: Bearer ${CPA_MANAGEMENT_KEY:?Set your CLIProxyAPI management key}" \
  http://127.0.0.1:8317/v8/management/plugins/store/secretguard/install
```

手动安装的步骤，请参阅英文文档的 [Install manually](README.md#install-manually)。

## 使用方法

在仪表盘打开 **设置 → 测试文字**，然后粘贴这个示例。
示例使用虚构的密码与保留的示例域名。

```text
postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

使用默认规则时，测试器会显示 **已替换 1 个**，并列出 `secretguard/url-credentials`。
测试器不会连接数据库，也不会把文本发送给模型。

实际请求经过 CLIProxyAPI 时，模型收到的 URL 会以 `[[SECRET_<ID>]]` 替换密码。
如果模型把占位符复制到回复或工具参数中，客户端会从当前请求的映射表取得原始值。
请求完成后，插件会丢弃这个映射表，且不会写入磁盘。

### 仪表盘语言

仪表盘支持 English、繁體中文与简体中文三种语言。
仪表盘默认按照浏览器的语言偏好显示。
如果浏览器的偏好列表中没有这些语言，仪表盘会显示 English。
如需更改语言，请在仪表盘的语言选择器中选择 English、繁體中文或简体中文。
仪表盘会在这个浏览器中记住你的选择。

## 占位符密钥

占位符密钥让占位符 ID 保持稳定，从而让重复的历史内容更容易命中提示缓存。
它不是 CLIProxyAPI 管理密钥，也不是模型 API 密钥。

- **默认。** 不设置 `key_file`。
  插件会创建并重复使用 `<plugins.dir>/data/secretguard/key`。
  如果在容器中运行 CLIProxyAPI，请把插件数据目录放在持久卷上。
- **自定义文件。** 如果要在插件目录之外管理密钥，请使用 `key_file`。
  生成 32 个随机字节，并以 64 个十六进制字符存入文件。
  只让获得授权的账户读取这个文件。
  不要把这个值放进 `config.yaml` 或版本控制。

**`key_file` 会更改密钥来源。** 如果插件无法读取文件，或密钥格式无效，就会阻止模型请求。
更改生产环境之前，请先备份当前的密钥，并在测试环境中测试新路径。
不同的密钥会改变占位符 ID，并可能导致上游提示缓存未命中。
如需撤销更改，请恢复先前的密钥与设置。
这无法恢复已过期的上游缓存条目。

在 **设置 → 一般 → 占位符密钥文件** 中输入文件路径，然后选择 **保存**。
也可以在 CLIProxyAPI 现有的 `secretguard` 设置中加入 `key_file`：

```yaml
plugins:
  configs:
    secretguard:
      key_file: /run/secrets/secretguard-key
```

请使用 CLIProxyAPI 进程可以读取的路径。
在容器中，请使用容器内的路径。
更改生效后，请确认仪表盘显示 **保护中**。

## 为什么选择 SecretGuard

如果你的 AI 编程代理需要把凭据传给工具，又不想把原始值发送给模型，请选择 SecretGuard。

- **工具正常运行。** 在回复与工具参数中还原已知的占位符，即使占位符跨越多个流式事件也一样。
- **历史内容保持稳定。** 插件默认保存密钥，并为同一调用方的同一个值重复使用占位符 ID。
- **只在请求内还原。** 插件不保存原始值的历史记录。
- **出错时阻止请求。** 已加载的插件遇到无效设置或扫描错误时，会阻止请求。

与其他 CLIProxyAPI 插件的比较，请参阅 [Why SecretGuard?](README.md#why-secretguard) 或 [為什麼選擇 SecretGuard](README.zh-TW.md#為什麼選擇-secretguard)。

## 限制

- **规则覆盖范围。** 如果没有任何启用的替换规则找到某个值，该值可能会发送到模型。
  模型不需要的凭据，请存放在机密管理工具中。
- **请求范围。** 插件检查 JSON 字符串值，不检查请求头或非 JSON 的上传内容。
  插件会跳过二进制数据，也不会修改已签名或已加密的推理字段。
- **依赖主机。** 只有在 CLIProxyAPI 已加载插件时，遇到设置或扫描错误才会阻止请求。
  更改主机或插件之后，请确认仪表盘显示 **Protecting**。
- **客户端处理。** 回复与工具调用可能包含已还原的值。
  插件不会防止这些值出现在客户端日志中，也不会决定工具是否应该运行。

## 参与贡献

请在 [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues) 提问与报告错误。
报告时请使用示例值，不要使用真实的凭据。
欢迎提交 Pull Request。
构建与测试步骤请参阅 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。

## 许可证

[AGPL-3.0-only](LICENSE)
