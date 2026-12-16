import { badge, card, element, replaceContent } from './dom.js';
import { formatNumber } from './format.js';

// The tester of the Settings tab. It shows what the plugin does with a text,
// with the settings in the form, and runs again after each change of the text
// or of the form. The settings tab sends the request: see check in
// settings.js.

// KIND groups the outcomes of a finding by what reaches the model API.
const KIND = { replaced: 'replaced', allowed: 'kept', too_short: 'kept', rule_off: 'watch', watch: 'watch' };

function outcome(finding) {
  if (finding.reason === 'allowed') return ['The allow rule ', element('code', null, finding.allow), ' covers it.'];
  if (finding.reason === 'too_short') return 'Shorter than the shortest secret.';
  if (finding.reason === 'rule_off') return 'The rule is off. The list of recent secrets shows it.';
  if (finding.reason === 'watch') return 'Only a watch rule finds it. The list of recent secrets shows it.';
  return 'Goes to the model API as a placeholder.';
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
    placeholder: 'Paste text with a value to check, such as a log line or a config line.',
    'aria-describedby': 'test-value-help',
    oninput: () => onInput(),
  });
  const draftBadge = element('span');
  const summary = element('p', { class: 'tester__summary', role: 'status' });
  const preview = element('pre', { class: 'tester__preview', 'aria-label': 'The text with each finding marked' });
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
      setSummary('No rule finds a secret in this text.');
    } else {
      setSummary(
        [
          counts.replaced ? badge('success', `${formatNumber(counts.replaced)} replaced`) : null,
          counts.watch ? badge('warning', `${formatNumber(counts.watch)} sent unchanged`) : null,
          counts.kept ? badge('', `${formatNumber(counts.kept)} not replaced`) : null,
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
            element('button', { class: 'link-button mono', type: 'button', title: 'Show this rule in the form', onclick: () => onRuleClick(finding.rule) }, finding.rule),
          ),
          element('span', { class: 'findings__outcome' }, outcome(finding)),
        );
      }),
    );
  }

  return {
    element: card(
      'Test a text',
      draftBadge,
      element(
        'div',
        { class: 'card__body stack tester' },
        element(
          'div',
          { class: 'field' },
          element('label', { class: 'field__label visually-hidden', for: 'test-value' }, 'Text to check'),
          value,
          element(
            'p',
            { class: 'field__help', id: 'test-value-help' },
            'The test runs as you type, with the settings in the form. CLIProxyAPI checks the text and does not keep it.',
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
      replaceContent(draftBadge, dirty ? badge('warning', 'With unsaved changes') : null);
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
      setSummary(badge('error', 'Not tested'), ' ', text);
    },
  };
}
