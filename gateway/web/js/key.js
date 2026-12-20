import { element } from './dom.js';
import { createLanguagePicker } from './language-picker.js';
import { PRODUCT_NAME, t } from './locale.js';

const STORAGE_NAME = 'secretguard.managementKey';

// The management key lives in sessionStorage: it stays while this tab is open
// and is never sent anywhere but this CLIProxyAPI. The key dialog is modal and
// sits over the page, so a rejected key does not throw away unsaved settings.
export function createKeyStore() {
  let key = readStored();
  let pendingPrompt = null;

  const input = element('input', {
    class: 'input',
    id: 'management-key',
    type: 'password',
    autocomplete: 'off',
    spellcheck: 'false',
    required: true,
  });
  const message = element('p', { class: 'field__error', id: 'management-key-error' });
  const form = element(
    'form',
    { class: 'key-dialog__body', method: 'dialog' },
    element('h1', { class: 'key-dialog__title', id: 'key-dialog-title' }, PRODUCT_NAME),
    createLanguagePicker(),
    element(
      'p',
      { class: 'key-dialog__text' },
      t(
        'Enter the management key of CLIProxyAPI. The key stays in this browser tab, and the page sends it only to this CLIProxyAPI.',
        '請輸入 CLIProxyAPI 的管理金鑰。金鑰只保留在這個分頁，且只會傳給目前的 CLIProxyAPI。',
        '请输入 CLIProxyAPI 的管理密钥。密钥仅保存在此标签页，且只会发送给当前的 CLIProxyAPI。',
      ),
    ),
    element(
      'div',
      { class: 'field' },
      element('label', { class: 'field__label', for: 'management-key' }, t('Management key', '管理金鑰', '管理密钥')),
      input,
      message,
    ),
    element('button', { class: 'button button--primary', type: 'submit' }, t('Connect', '連線', '连接')),
  );
  const dialog = element('dialog', { class: 'key-dialog card', 'aria-labelledby': 'key-dialog-title' }, form);
  // The page cannot work without a key, so Escape does not close the dialog.
  dialog.addEventListener('cancel', (event) => event.preventDefault());
  document.body.append(dialog);

  function prompt(text) {
    message.textContent = text;
    message.hidden = !text;
    if (text) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', message.id);
    } else {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
    if (pendingPrompt) return pendingPrompt;
    pendingPrompt = new Promise((resolve) => {
      const submit = (event) => {
        const value = input.value.trim();
        if (!value) {
          event.preventDefault();
          return;
        }
        form.removeEventListener('submit', submit);
        key = value;
        store(value);
        input.value = '';
        pendingPrompt = null;
        resolve(value);
      };
      form.addEventListener('submit', submit);
    });
    if (!dialog.open) dialog.showModal();
    input.focus();
    return pendingPrompt;
  }

  return {
    async current() {
      return key || prompt('');
    },
    // CLIProxyAPI rejected the key: ask again. Calls waiting at the same time
    // share one dialog.
    async replace(reason) {
      key = '';
      forgetStored();
      return prompt(reason);
    },
    forget() {
      key = '';
      forgetStored();
    },
  };
}

function readStored() {
  try {
    return sessionStorage.getItem(STORAGE_NAME) ?? '';
  } catch {
    return '';
  }
}

function store(value) {
  try {
    sessionStorage.setItem(STORAGE_NAME, value);
  } catch {
    // Without storage the key stays in memory until the page closes.
  }
}

function forgetStored() {
  try {
    sessionStorage.removeItem(STORAGE_NAME);
  } catch {
    // Nothing is stored.
  }
}
