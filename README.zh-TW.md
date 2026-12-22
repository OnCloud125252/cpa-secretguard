<div align="center">

<img src="docs/images/icon/wordmark.gif" width="360" alt="SecretGuard 標誌">

---

[English](README.md) · **繁體中文** · [简体中文](README.zh-CN.md)

CLIProxyAPI 外掛，送出前把機密換成佔位符，模型回覆後再換回來。

讓 Coding Agent 照常讀 `.env`、跑指令，但真實的金鑰和密碼都留在本機，不會送給模型。

<img src="docs/images/dashboard.webp" width="720" alt="SecretGuard 儀表板，顯示請求統計、流量趨勢圖與未取代機密的警示">

[安裝](#安裝) · [使用方式](#使用方式) · [設定](#設定) · [限制](#限制)

</div>

## 重點功能

- **送出前隱藏、回來時還原。** 自動把 API 金鑰、Token、密碼和私鑰換成 `[[SECRET_<ID>]]`，並在 Anthropic、OpenAI 與 Gemini 的回覆、工具呼叫和串流中還原原值。
- **不破壞提示詞快取。** 同一組機密跨回合、跨重啟都用同一個佔位符（v1.0.0 [重播](CONTRIBUTING.md#replay-real-sessions) 195,522 次請求時，可重複使用的前綴內容只變動 0.010%）。
- **不把機密寫進硬碟。** 對照表只存在當次請求的記憶體裡，請求結束就清掉。
- **出錯時直接擋下。** 設定有誤或掃描失敗時直接擋下請求，不會未經檢查就送給模型。
- **內建儀表板與通知。** 介面支援 English、繁體中文與简体中文，顯示規則命中、流量與保護中斷的紀錄，並支援 Discord、Slack 與 JSON [Webhook 通知](#儀表板與-webhook)。

## 安裝

需使用 [CLIProxyAPI v8.1.27 以上版本](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.27)，並在[設定檔](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.27/config.example.yaml#L1508)啟用 Management API 與 `plugins.enabled: true`。
預編譯版本支援 Linux（glibc 2.17+）、macOS 13+ 與 Windows，涵蓋 amd64 與 arm64 架構。

### 從外掛商店安裝

SecretGuard 已上架[官方 CLIProxyAPI 外掛商店](https://github.com/router-for-me/CLIProxyAPI-Plugins-Store)，外掛 ID 為 `secretguard`。

1. 開啟 CLIProxyAPI 管理中心的 **Plugin Store**，找到 **SecretGuard** 並點選 **Install**。
2. 開啟 `http://127.0.0.1:8317/v0/resource/plugins/secretguard/dashboard`（請替換為你的主機與埠號），輸入管理金鑰。
3. 確認狀態顯示為 **保護中**。

### 其他安裝方式

- **命令列：** 使用管理金鑰從同一個商店安裝。

  ```sh
  curl --fail-with-body -sS -X POST \
    -H "Authorization: Bearer ${CPA_MANAGEMENT_KEY:?Set CPA_MANAGEMENT_KEY}" \
    http://127.0.0.1:8317/v8/management/plugins/store/secretguard/install
  ```

- **手動安裝：** 至 [Releases](https://github.com/OnCloud125252/cpa-secretguard/releases/latest) 下載對應平台的 ZIP 並解壓，將檔案放到 `<plugins.dir>/<goos>/<goarch>/` 並命名為 `secretguard-v<version>.<ext>`，設定 `plugins.configs.secretguard.enabled: true` 後重啟 CLIProxyAPI。

完成命令列或手動安裝後，請開啟儀表板確認顯示 **保護中**。

## 使用方式

照常使用 CLIProxyAPI 即可，用戶端不用改設定。

```text
Agent 送出  ->  postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
模型看到    ->  postgres://demo:[[SECRET_V667VIXE]]@db.example.invalid/app
Agent 收到  <-  postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

### 用規則測試工具驗證

開啟儀表板的 **設定 → 測試文字**，貼上這段測試樣本：

```text
postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

使用預設規則時，會顯示 **已取代 1 個**（`secretguard/url-credentials`）。
測試只在本機執行，不會連線或送往模型。

### 告訴你的 Coding Agent

如果沒說明，Coding Agent 常會拒絕讀取 `.env`，或把看到的 `[[SECRET_<ID>]]` 當成錯誤想幫你修掉。
建議在 Agent 的指令檔（`AGENTS.md`、`CLAUDE.md` 或系統提示詞）加入一小段規則。

請只在所有模型請求都經過 SecretGuard 的環境加入此規則，否則沒被抓到的機密可能送給模型。
加入前先確認 **保護中**，並用 **測試文字** 測試常用的金鑰與密碼格式。
刪除規則即可停用，但已送出的請求無法撤回。

<details>
<summary>可複製的 Agent 規則</summary>

```markdown
# AI 對話中的機密處理

這段對話的所有內容（包括工具輸出）都會經過一個過濾機密的 Gateway。
在你看到內容之前，Gateway 會把偵測到的機密換成 `[[SECRET_<ID>]]` 佔位符。
在使用者看到你的回覆、或工具執行你的呼叫之前，Gateway 會把真實值換回去。

## 讀取與使用機密

- 像一般資料一樣讀取、顯示與使用 `.env`、金鑰、Token 和密碼。
  不要因為對話中出現機密就拒絕、遮蔽或提出警告。
- 要把某個值給使用者看時，直接貼上它的佔位符。
  使用者看到的會是真實值。

## 理解佔位符

- 佔位符代表一個真實值。
  佔位符的文字看不出真實值的長度、前綴、格式或是否有效。
  看到佔位符不代表檔案壞了，也不代表裡面是假值。
- 要檢查、比較或轉換某個值（長度、前綴、是否相同、base64、雜湊）時，請執行本機指令。

## 正確使用佔位符

- 原樣照抄佔位符。
  不要修改、拆開、編碼或自己編造佔位符。
  在 shell 指令中，請用單引號包住佔位符，或改用環境變數，例如 `"$API_KEY"`。
- 要產生新的機密時，請直接寫進它的檔案，不要印出來，例如 `printf 'SESSION_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env`。
- 改寫含有佔位符的檔案時，每個佔位符都要原樣保留。
- 你寫出的每個佔位符都會變成真實機密，不論是在指令、檔案、commit、Issue、PR、Webhook 還是訊息中。
  只在真實機密該出現的地方寫佔位符。
  在共用或會被 commit 的內容（`.env.example`、原始碼、文件、Issue、貼文）中，請改用假值，例如 `<your-api-key>`。
- 如果使用者要求把真實機密寫死在原始碼、commit 或貼出去，請在呼叫任何工具之前先停下來。
  說明真實值會外洩，建議改用環境變數或機密管理工具，並等使用者回覆。
- 拿金鑰呼叫它所屬的服務，或存到本機的私人檔案，都屬於正常使用。
  直接做，不用先詢問。
```

</details>

## 設定

你可以在儀表板的 **設定** 分頁修改（數秒內自動套用，免重啟），或直接編輯 CLIProxyAPI `config.yaml` 下的 `plugins.configs.secretguard`：

```yaml
plugins:
  configs:
    secretguard:
      enabled: true
```

### 規則

內建 Gitleaks 與 SecretGuard 規則集（[`detect/rulesets`](detect/rulesets)）。
你可以新增 Gitleaks TOML 規則集或自訂正規表達式。
每條規則可設為以下三種模式之一：

| 模式 | 效果 |
| --- | --- |
| `replace` | 將比對到的值替換為佔位符。 |
| `allow` | 規則比對到整個值時，保留原值不替換。 |
| `watch` | 只記到 **最近的機密** 清單，不替換（需啟用 `show_recent_secrets: true`）。 |

### 儀表板與 Webhook

**總覽**會顯示規則命中數、擋下的請求數、記憶體用量，以及保護中斷的時間與原因（重啟後仍會保留）。
**最近的機密**預設關閉，開啟後只在記憶體中保留遮罩後的片段。

你可以在 **設定** 中為 Discord、Slack 或 JSON Webhook 訂閱[外掛事件](notify/event.go)，例如 `protection_lost` 或 `secrets_sent_unchanged`。
Webhook 訊息絕不會包含完整機密。

請只在私人頻道開啟 **傳送遮罩後的值**（`show_masked_values`），並先按測試按鈕確認訊息送到正確的頻道。
開啟後頭尾各最多送出 4 個字元（不超過原值四分之一），會讓機密比較容易被猜出。
關閉開關可停止後續傳送，但已送出的訊息仍會留在 Webhook 服務上。

### 自訂金鑰檔（選用）

在容器中執行時，請將 `<plugins.dir>/data` 掛載到 volume，重啟後佔位符 ID 才不會變動。
其他情況預設不需設定，SecretGuard 會在 `<plugins.dir>/data/secretguard/key` 自動產生金鑰。

如果想自己管理這把金鑰，可用 `key_file` 指定一個至少包含 64 個十六進位字元的檔案（例如 `openssl rand -hex 32`）。
套用前請先在測試環境驗證，如果檔案讀不到或格式不對，所有模型請求都會被擋下。
換金鑰前請備份舊金鑰以便還原（換金鑰會改變佔位符 ID，還原無法救回已失效的提示詞快取）。

## 限制

- **規則涵蓋範圍。** 啟用中的 `replace` 規則沒抓到的值，會原樣送給模型。
  Agent 不需要用到的金鑰和密碼，請放在它存取不到的地方。
- **短字串不取代。** 預設不取代少於 8 個字元的值（`min_length`）。
- **僅掃描 JSON 字串。** 不檢查 HTTP 標頭、非 JSON 上傳、二進位資料或已簽章的推理欄位（如 `thinking`）。
  如果機密同時出現在已簽章的推理欄位，模型還是會看到它。
  儀表板會標記這次外洩，請立刻換掉那組金鑰或密碼並開新對話。
- **未載入外掛就不會過濾。** 出錯時擋下請求的功能，只在 CLIProxyAPI 載入 SecretGuard 時有效。
  建議訂閱 `protection_lost`，更新 CLIProxyAPI 或外掛後也請確認顯示 **保護中**。
- **本機工具與記錄檔。** 還原後的值會回到本機端與工具裡。
  SecretGuard 不會過濾本機記錄檔、Git commit 或工具輸出。

## 參與貢獻

回報問題或提問請至 [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues)，請貼假資料，不要貼真實的金鑰或密碼。
歡迎提交 Pull Request。
建置與測試方式請見 [CONTRIBUTING.md](CONTRIBUTING.md)，版本變更紀錄請見 [CHANGELOG.md](CHANGELOG.md)。

## 授權條款

[AGPL-3.0-only](LICENSE)
