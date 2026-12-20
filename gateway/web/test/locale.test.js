import assert from 'node:assert/strict';
import { test } from 'node:test';
import { languageURL, selectLocale } from '../js/locale.js';

test('the URL language takes priority over the saved and browser languages', () => {
  assert.equal(selectLocale('en', 'zh-TW', ['zh-TW']), 'en');
  assert.equal(selectLocale('zh-CN', 'zh-TW', ['en-US']), 'zh-CN');
  assert.equal(selectLocale('invalid', 'zh-TW', ['en-US']), 'zh-TW');
});

test('the first supported browser preference wins', () => {
  assert.equal(selectLocale(null, null, ['ja', 'zh-Hant-HK', 'en-US']), 'zh-TW');
  assert.equal(selectLocale(null, null, ['en-GB', 'zh-TW']), 'en');
  assert.equal(selectLocale(null, null, ['zh-CN', 'zh-TW']), 'zh-CN');
  assert.equal(selectLocale(null, null, ['zh-Hans-TW']), 'zh-CN');
  assert.equal(selectLocale(null, null, ['zh-HK']), 'zh-TW');
  assert.equal(selectLocale(null, null, []), 'en');
});

test('switching languages preserves the path, other options, and selected tab', () => {
  assert.equal(
    languageURL('https://example.test/proxy/dashboard?broken&lang=en#settings', 'zh-TW'),
    'https://example.test/proxy/dashboard?broken=&lang=zh-TW#settings',
  );
});
