import { badge, card, element, replaceContent } from './dom.js';
import { formatNumber } from './format.js';
import { t } from './locale.js';

// The tester of the Settings tab. It shows what the plugin does with a text,
// with the settings in the form, and runs again after each change of the text
// or of the form. The settings tab sends the request: see check in
// settings.js.

// KIND groups the outcomes of a finding by what reaches the model API.
const KIND = { replaced: 'replaced', allowed: 'kept', too_short: 'kept', rule_off: 'watch', watch: 'watch' };

function outcome(finding) {
  if (finding.reason === 'allowed') return [t('The allow rule ', '允許規則 ', '允许规则 '), element('code', null, finding.allow), t(' covers it.', ' 涵蓋了這個值。', ' 涵盖了这个值。')];
  if (finding.reason === 'too_short') return t('Shorter than the shortest secret.', '比最短機密還短。', '比最短机密还短。');
  if (finding.reason === 'rule_off') return t('The rule is off. The list of recent secrets shows it.', '這條規則已關閉。最近的機密清單會顯示它。', '这条规则已关闭。最近的机密清单会显示它。');
  if (finding.reason === 'watch') return t('Only a watch rule finds it. The list of recent secrets shows it.', '只有只觀察規則找到它。最近的機密清單會顯示它。', '只有只观察规则找到它。最近的机密清单会显示它。');
  return t('Goes to the model API as a placeholder.', '以佔位符送往模型 API。', '以占位符送往模型 API。');
}

// highlight returns the text with a mark on each finding. A part of the text
// gets one mark at most: the finding that starts first wins.
export function highlightRanges(text, findings) {
  const ranges = [];
  for (const finding of findings) {
    if (!finding.match) continue;
    for (let start = text.indexOf(finding.match); start >= 0; start = text.indexOf(finding.match, start + finding.match.length)) {
      ranges.push({ start, end: start + finding.match.length, kind: KIND[finding.reason] ?? 'replaced' });
    }
  }
  ranges.sort((left, right) => left.start - right.start || right.end - left.end);
  const kept = [];
  for (const range of ranges) {
    if (!kept.length || range.start >= kept[kept.length - 1].end) kept.push(range);
  }
  return kept;
}

export function createTester({ onInput, onRuleClick }) {
  const value = element('textarea', {
    class: 'textarea tester__input',
    id: 'test-value',
    rows: 5,
    spellcheck: 'false',
    placeholder: t('Paste text with a value to check, such as a log line or a config line.', '貼上含有要檢查之值的文字，例如一行日誌或設定。', '贴上含有要检查之值的文字，例如一行日志或设置。'),
    'aria-describedby': 'test-value-help',
    oninput: () => onInput(),
  });
  const draftBadge = element('span');
  const summary = element('p', { class: 'tester__summary', role: 'status' });
  const preview = element('pre', { class: 'tester__preview', 'aria-label': t('The text with each finding marked', '標示出每個發現的文字', '标示出每个发现的文字') });
  const results = element('ul', { class: 'findings' });
  preview.hidden = true;

  function setSummary(...content) {
    replaceContent(summary, content);
  }

  function clear() {
    preview.hidden = true;
    replaceContent(results);
  }

  function showFindings(unordered) {
    const text = value.value;
    // The list follows the text, so it reads in the order of the marks.
    const position = (finding) => {
      const index = text.indexOf(finding.match);
      return index < 0 ? text.length : index;
    };
    const findings = [...unordered].sort((left, right) => position(left) - position(right));
    const ranges = highlightRanges(text, findings);
    const parts = [];
    let cursor = 0;
    for (const range of ranges) {
      parts.push(text.slice(cursor, range.start));
      parts.push(element('mark', { class: `mark mark--${range.kind}` }, text.slice(range.start, range.end)));
      cursor = range.end;
    }
    parts.push(text.slice(cursor));
    replaceContent(preview, parts);
    preview.hidden = ranges.length === 0;

    const counts = { replaced: 0, kept: 0, watch: 0 };
    for (const finding of findings) counts[KIND[finding.reason] ?? 'replaced'] += 1;
    if (!findings.length) {
      setSummary(t('No rule finds a secret in this text.', '沒有規則在這段文字中找到機密。', '没有规则在这段文字中找到机密。'));
    } else {
      const replaced = formatNumber(counts.replaced);
      const watched = formatNumber(counts.watch);
      const kept = formatNumber(counts.kept);
      setSummary(
        [
          counts.replaced ? badge('success', t(`${replaced} replaced`, `已取代 ${replaced} 個`, `已替换 ${replaced} 个`)) : null,
          counts.watch ? badge('warning', t(`${watched} sent unchanged`, `${watched} 個未經取代送出`, `${watched} 个未经替换送出`)) : null,
          counts.kept ? badge('', t(`${kept} not replaced`, `${kept} 個未取代`, `${kept} 个未替换`)) : null,
        ]
          .filter(Boolean)
          .flatMap((node) => [node, ' ']),
      );
    }
    replaceContent(
      results,
      findings.map((finding) => {
        const kind = KIND[finding.reason] ?? 'replaced';
        return element(
          'li',
          { class: `findings__item findings__item--${kind}` },
          element('code', { class: 'findings__match' }, finding.match),
          element(
            'span',
            { class: 'findings__rule' },
            element('button', { class: 'link-button mono', type: 'button', title: t('Show this rule in the form', '在表單中顯示這條規則', '在表单中显示这条规则'), onclick: () => onRuleClick(finding.rule) }, finding.rule),
          ),
          element('span', { class: 'findings__outcome' }, outcome(finding)),
        );
      }),
    );
  }

  return {
    element: card(
      t('Test a text', '測試文字', '测试文字'),
      draftBadge,
      element(
        'div',
        { class: 'card__body stack tester' },
        element(
          'div',
          { class: 'field' },
          element('label', { class: 'field__label visually-hidden', for: 'test-value' }, t('Text to check', '要檢查的文字', '要检查的文字')),
          value,
          element(
            'p',
            { class: 'field__help', id: 'test-value-help' },
            t(
              'The test runs as you type, with the settings in the form. CLIProxyAPI checks the text and does not keep it.',
              '測試會在你輸入時以表單中的設定執行。CLIProxyAPI 會檢查文字，但不會保留。',
              '测试会在你输入时以表单中的设置运行。CLIProxyAPI 会检查文字，但不会保留。',
            ),
          ),
        ),
        summary,
        preview,
        results,
      ),
    ),
    text: () => value.value,
    focus: () => value.focus(),
    setDraft(dirty) {
      replaceContent(draftBadge, dirty ? badge('warning', t('With unsaved changes', '含未儲存的變更', '含未保存的变更')) : null);
    },
    setEmpty() {
      clear();
      setSummary();
    },
    setPending() {
      summary.classList.add('tester__summary--pending');
    },
    setFindings(findings) {
      summary.classList.remove('tester__summary--pending');
      showFindings(findings);
    },
    setProblem(text) {
      summary.classList.remove('tester__summary--pending');
      clear();
      setSummary(badge('error', t('Not tested', '未測試', '未测试')), ' ', text);
    },
  };
}
