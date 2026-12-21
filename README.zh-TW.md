<div align="center">

# SecretGuard

[English](README.md) · **繁體中文** · [简体中文](README.zh-CN.md)

CLIProxyAPI 外掛，會把模型 API 請求中的機密換成穩定的佔位符，並在回應中還原。

可在[官方 CLIProxyAPI 外掛商店](https://github.com/router-for-me/CLIProxyAPI-Plugins-Store)取得。

<img src="docs/images/dashboard.webp" width="720" alt="SecretGuard 儀表板，顯示範例請求數、流量圖表，以及機密未經取代就送出的警告">

[安裝](#安裝) · [使用方式](#使用方式) · [為什麼選擇 SecretGuard](#為什麼選擇-secretguard) · [提示快取](#提示快取)

</div>

## 重點功能

- **取代與還原。** 取代 JSON 請求中偵測到的 API 金鑰、權杖、私密金鑰與密碼。
  即使佔位符跨越多個串流事件，也會[在回覆與工具呼叫中還原](#請求與回應)。
- **只在請求內還原。** 從[目前請求的對照表](#請求與回應)還原，不使用原始值的歷史紀錄。
- **跨回合保持穩定。** 只要金鑰不變，同一呼叫端的同一個值會重複使用同一個佔位符。
  這可讓[重複的歷史內容保有提示快取的資格](#提示快取)。
- **三種規則模式。** 使用 Gitleaks 與內建規則，或加入自訂規則來[取代、允許或監看](#規則)某個值。
- **發生錯誤時阻擋。** 外掛載入後，遇到無效設定或掃描錯誤時會[阻擋請求](#限制)。
  外掛不會讓這些請求未經檢查就送出。
- **儀表板與警示。** 查看規則命中次數、被阻擋的請求與流量趨勢。
  可[傳送警示](#監控)到 Discord、Slack 或 JSON webhook。
- **比較選項。** 各 CLIProxyAPI 外掛之間的取捨，請參閱[為什麼選擇 SecretGuard](#為什麼選擇-secretguard)。

## 安裝

請使用 [CLIProxyAPI v8.1.27 或更新版本](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.1.27)。
在 [CLIProxyAPI 設定](https://github.com/router-for-me/CLIProxyAPI/blob/v8.1.27/config.example.yaml#L1508)中啟用 Management API，並設定 `plugins.enabled: true`。
發行版本支援 amd64 與 arm64 架構的 Linux、macOS 與 Windows。
macOS 版本需要 macOS 13 或更新版本。
Linux 版本需要 glibc 2.17 或更新版本。

### 從官方外掛商店安裝

不需要新增商店來源，也不需要下載 ZIP 檔。

**安裝後會立即啟用外掛。** 無效的設定可能會阻擋流量。
請先備份 CLIProxyAPI 設定，並在測試環境中安裝。
若要復原新的安裝，請在管理中心解除安裝 SecretGuard。
解除安裝會移除外掛的設定，新的請求也不再受到保護。
已送出的請求無法復原。

1. 在 CLIProxyAPI 管理中心開啟 **Plugin Store**。
2. 找到 SecretGuard，然後選取 **Install**。
   商店使用的外掛 ID 是 `secretguard`。
3. 開啟[儀表板](http://127.0.0.1:8317/v0/resource/plugins/secretguard/dashboard)，然後輸入管理金鑰。
4. 確認儀表板顯示 **保護中**。

第一次安裝不需要設定佔位符金鑰。
請參閱[佔位符金鑰](#佔位符金鑰)。

### 從命令列安裝

此指令會從同一個商店安裝。
它使用預設的本機位址，以及 `CPA_MANAGEMENT_KEY` 中的 CLIProxyAPI 管理金鑰。

```sh
curl --fail-with-body --silent --show-error --request POST \
  --header "Authorization: Bearer ${CPA_MANAGEMENT_KEY:?Set your CLIProxyAPI management key}" \
  http://127.0.0.1:8317/v8/management/plugins/store/secretguard/install
```

### 手動安裝

[下載適用於你的平台的 ZIP 檔](https://github.com/OnCloud125252/cpa-secretguard/releases/latest)。
將函式庫解壓縮到 `<plugins.dir>/<goos>/<goarch>/`，並命名為 `secretguard-v<version>.<extension>`。
設定 `plugins.configs.secretguard.enabled: true`，然後重新啟動 CLIProxyAPI。

以命令列或手動安裝後，請開啟儀表板並確認顯示 **保護中**。

## 使用方式

| 模式 | 用途 | 結果 |
| --- | --- | --- |
| 規則測試器 | 不呼叫模型就檢查範例。 | 預覽規則比對到的內容。 |
| 模型請求 | 透過 CLIProxyAPI 傳送 JSON 請求。 | 上游收到佔位符，回覆中則是還原後的值。 |

第一次檢查時，請在儀表板開啟 **設定 → 測試文字**，然後貼上這個範例。
範例使用虛構的密碼與保留的範例網域。

```text
postgres://demo:Demo2^Tide7!Map@db.example.invalid/app
```

使用預設規則時，測試器會顯示 **已取代 1 個**，並列出 `secretguard/url-credentials`。
測試器不會連線到資料庫，也不會把文字送給模型。

### 請求與回應

以這個範例送出實際請求時，模型收到的 URL 會以 `[[SECRET_<ID>]]` 取代密碼。
若模型把佔位符複製到回覆或工具引數中，用戶端會從目前請求的對照表取得原始值。
請求完成後，外掛會捨棄這個對照表，且不會把它寫入磁碟。
外掛無法只靠舊的佔位符找回原始值。

[串流測試](redact/stream_test.go)涵蓋 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses 與 Gemini。

### 提示快取

[OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching) 等供應商可以重複使用未變更的提示前綴。
若較早的佔位符改變，供應商可能需要重新處理其餘的歷史內容。
SecretGuard 會為同一呼叫端的同一個值重複使用佔位符 ID，並預設儲存其金鑰。
新的金鑰、規則變更，或在較晚回合才首次偵測到的值，仍可能改變前綴。

[本機重播工具](CONTRIBUTING.md#replay-real-sessions)（英文）會檢查先前請求中有哪些部分保持不變。
它測量的是位元組，不是模型供應商的快取命中、token 數或費用。

#### 本機重播結果

我們在同一份重建的 Pi 工作階段快照上，執行了 [2026 年 12 月的原型](https://github.com/OnCloud125252/cpa-secretguard/commit/52bab05)與 SecretGuard v1.0.0。
兩次執行都處理了 172,337 個請求，其中 169,938 個在遮蔽前具有可重複使用的前綴。
另一組較新的工作階段則以不同的流量檢查 v1.0.0。

| 版本與樣本 | 可比較的請求 | 前綴中斷 | 損失的可重用位元組 |
| --- | ---: | ---: | ---: |
| 原型，歷史快照 | 169,938 | 70 | 0.011% |
| v1.0.0，同一份快照 | 169,938 | 87 | 0.015% |
| v1.0.0，較新的工作階段 | 15,428 | 8 | 0.001% |

在同一份快照上，v1.0.0 標記了 37,831 個請求，原型則是 32,420 個。
v1.0.0 的前綴中斷也多了 17 次。
較新的樣本是獨立的樣本，無法顯示版本之間的改善。

在另一次 12 月 11 日的重播中，[`privacygateway` v0.1.8](https://github.com/modifiMou/cpa-privacygateway/releases/tag/v0.1.8) 依該次估計損失了 98.6% 的歷史位元組。
它的[每個請求隨機佔位符前綴](https://github.com/modifiMou/cpa-privacygateway/blob/v0.1.8/redact/mapping.go#L50-L80)每次都會改變遮蔽後的文字。
在該次執行中，它的[預設 1 MiB 本文上限](https://github.com/modifiMou/cpa-privacygateway/blob/v0.1.8/config.go#L61-L73)拒絕了 171,270 個請求中的 57,014 個。
該次執行使用不同的樣本與方法。
它不是直接對比的基準測試。

### 佔位符金鑰

佔位符金鑰讓佔位符 ID 保持穩定。
它不是 CLIProxyAPI 管理金鑰，也不是模型 API 金鑰。

- **預設。** 不設定 `key_file`。
  外掛會建立並重複使用 `<plugins.dir>/data/secretguard/key`。
  若在容器中執行 CLIProxyAPI，請把外掛資料目錄放在持久性磁碟區上。
- **自訂檔案。** 若要在外掛目錄之外管理金鑰，請使用 `key_file`。
  產生 32 個隨機位元組，並以 64 個十六進位字元存入檔案。
  只讓獲得授權的帳戶讀取這個檔案。
  不要把這個值放進 `config.yaml` 或版本控制。

**`key_file` 會變更金鑰來源。** 若外掛無法讀取檔案，或金鑰格式無效，就會阻擋模型請求。
變更正式環境之前，請先備份目前的金鑰，並在測試環境中測試新路徑。
不同的金鑰會改變佔位符 ID，並可能造成上游提示快取未命中。
若要復原變更，請還原先前的金鑰與設定。
這無法還原已過期的上游快取項目。

在 **設定 → 一般 → 佔位符金鑰檔案** 中輸入檔案路徑。
選取 **儲存**。
你也可以在 CLIProxyAPI 現有的 `secretguard` 設定中加入 `key_file`：

```yaml
plugins:
  configs:
    secretguard:
      key_file: /run/secrets/secretguard-key
```

請使用 CLIProxyAPI 程序可以讀取的路徑。
在容器中，請使用容器內的路徑。
變更生效後，請確認儀表板顯示 **保護中**。

### 規則

| 規則模式 | 效果 |
| --- | --- |
| `replace` | 以佔位符取代比對到的值再送出。 |
| `allow` | 規則涵蓋整個比對結果時，保留原始值。 |
| `watch` | 開啟 **最近的機密** 清單時在清單中回報比對結果，但不取代。 |

例如，在加入 `replace` 規則之前，可以先加入 `watch` 規則，測量新的憑證格式出現的頻率。
在 **設定** 中可以加入 Gitleaks TOML 規則集、加入正規表示式，或關閉特定規則。
儲存之前，請先用測試器檢查。
請參閱[內建規則](detect/rulesets)與[規則設定](detect/ruleset.go)。

### 監控

在 **總覽** 中查看規則命中次數、被阻擋的請求、記憶體用量，以及外掛的停止紀錄。
重新啟動後，流量趨勢仍會保留。
**最近的機密** 清單預設為關閉。
開啟後，這份記憶體內的清單會顯示遮蔽後的值，以及部分值未經取代就送出的原因。
若可掃描文字中的機密也出現在已簽署的推理欄位中，SecretGuard 會回報該欄位，但不會修改它。

例如，讓 webhook 訂閱 `protection_lost` 與 `protection_restored`，以追蹤設定失敗與復原。
請使用 **設定** 中的 webhook 測試按鈕確認傳送結果。
Webhook 事件絕不包含完整的機密值。
若要辨認 `secrets_sent_unchanged` 與 `values_not_replaced` 中的值，請為某個 webhook 開啟 **傳送遮罩後的值**，或在它的設定中加上 `show_masked_values: true`。
這個 webhook 就會收到每個值的頭尾字元，內容與 **最近的機密** 顯示的相同。

> [!WARNING]
> 請只在只有你能讀的頻道開啟 `show_masked_values`。
> Webhook 服務會保存每則訊息，而值的頭尾字元會讓機密更容易被猜出。
> 每一端最多顯示 4 個字元，總共最多是值的四分之一。
> 關閉這個設定只會停止傳送新的遮罩值，不會刪除服務已保存的訊息。
請參閱[事件類型](notify/event.go)。

### 儀表板語言

儀表板提供 English、繁體中文與简体中文三種語言。
儀表板預設依照瀏覽器的語言偏好設定顯示。
若瀏覽器的偏好清單中沒有這些語言，儀表板會顯示 English。
若要變更語言，請在儀表板的語言選擇器中選取 English、繁體中文或简体中文。
儀表板會在這個瀏覽器中記住你的選擇。

## 為什麼選擇 SecretGuard

若你的 AI 程式設計代理需要把憑證傳給工具，又不想把原始值送給模型，請選擇 SecretGuard。

- **讓工具正常運作。** 在回覆與工具引數中還原已知的佔位符，即使佔位符跨越多個串流事件也一樣。
  外掛只使用目前請求的對照表，且不會把對照表寫入磁碟。
- **讓重複的歷史內容保持穩定。** 外掛預設會儲存金鑰，並為同一呼叫端的同一個值重複使用佔位符 ID。
  請參閱[提示快取重播結果](#本機重播結果)。
- **得知保護何時不足。** 已載入的外掛遇到無效設定或掃描錯誤時，會阻擋請求。
  若偵測到的憑證也出現在無法修改的已簽署推理欄位中，外掛可以回報這個情況。

### 相關外掛

| 外掛 | 適用情況 |
| --- | --- |
| [`privacyfilter`](https://github.com/rheodev/cpa-plugin-privacyfilter/tree/v0.3.0) 或 [`pii-filter`](https://github.com/helixnebulatech/cpa-plugin-pii-filter/tree/v0.4.0) | 只在請求端遮蔽聯絡資訊或其他個人資料，不需要在回覆中還原。 |
| [`cpa-reductant`](https://github.com/Moraxyc/cpa-reductant/tree/v0.1.12) 或 [`cpa-masking`](https://github.com/ygq-future/cpa-masking/tree/v0.1.2) | 需要可還原的遮蔽，以及更廣泛的個人資料偵測，例如姓名與地址。 |

[設定 `key_path` 時](https://github.com/Moraxyc/cpa-reductant/blob/v0.1.12/docs/en/configuration.md#state-isolation--alerts)，`cpa-reductant` 可以在重新啟動後保留金鑰與提示快取狀態。
`cpa-masking` 可以從[包含原始值的已儲存歷史紀錄](https://github.com/ygq-future/cpa-masking/blob/v0.1.2/internal/masking/history.go#L15-L25)還原。
SecretGuard 不會為了還原而保留原始值的歷史紀錄。

## 限制

- **規則涵蓋範圍。** 若沒有任何啟用中的取代規則找到某個值，該值可能會送達模型。
  模型不需要的憑證，請存放在機密管理工具中。
- **請求範圍。** 外掛會檢查 JSON 字串值，不檢查請求標頭或非 JSON 的上傳內容。
  外掛會略過二進位資料，也不會修改已簽署或加密的推理欄位。
  這些欄位可能帶有先前請求中的機密。
- **依賴主機。** 只有在 CLIProxyAPI 已載入外掛時，遇到設定或掃描錯誤才會阻擋請求。
  變更主機或外掛之後，請確認儀表板顯示 **保護中**。
- **用戶端處理。** 回覆與工具呼叫可能包含已還原的值。
  外掛不會防止這些值出現在用戶端記錄中，也不會決定工具是否應該執行。

## 參與貢獻

請在 [GitHub Issues](https://github.com/OnCloud125252/cpa-secretguard/issues) 提問與回報錯誤。
回報時請使用範例值，不要使用真實的憑證。
歡迎提交 Pull Request。
建置與測試步驟請參閱[貢獻指南](CONTRIBUTING.md)（英文）。
版本變更請參閱 [CHANGELOG.md](CHANGELOG.md)（英文）。

## 授權

[AGPL-3.0-only](LICENSE)
