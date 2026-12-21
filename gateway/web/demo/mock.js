'use strict';

// Sample answers of the management API, so the page runs without CLIProxyAPI.
// The answers follow the plugin: the counts agree with each other, saved
// settings apply after a short delay, and the checks match the plugin's
// checks. Regular expressions are checked with JavaScript, which is close to
// Go syntax but not the same. Not part of the plugin.

(() => {
  const PARAMETERS = new URLSearchParams(location.search);
  const BROKEN = PARAMETERS.has('broken');
  const CONFLICT = PARAMETERS.has('conflict');
  const CONFIG_ERROR = PARAMETERS.has('config-error');
  const EXPIRE = PARAMETERS.has('expire');
  const UPDATE = PARAMETERS.has('update');
  // The demo opens signed in. Open it with ?gate in a new tab to see the key form.
  if (!PARAMETERS.has('gate') && !sessionStorage.getItem('secretguard.managementKey')) {
    sessionStorage.setItem('secretguard.managementKey', 'demo');
  }

  const HOUR = 3600 * 1000;
  // The runs of the plugin, oldest first, in hours ago. The trends go on
  // across the stops, so every range of the charts is full: an update 25
  // days ago, a crash 14 days ago with 4 hours down, a kill 29 hours ago,
  // started again half an hour later, and a shutdown for an update 5 hours
  // ago.
  const RUNS = [
    { from: 800, to: 612, clean: true, cut: 2, cutWithSecrets: 0 },
    { from: 611.9, to: 330, clean: false, cut: 4, cutWithSecrets: 1 },
    { from: 326, to: 170, clean: true, cut: 0, cutWithSecrets: 0 },
    { from: 169.95, to: 107, clean: true, cut: 1, cutWithSecrets: 0 },
    { from: 106.5, to: 29, clean: false, cut: 5, cutWithSecrets: 2 },
    { from: 28.5, to: 5.25, clean: true, cut: 3, cutWithSecrets: 1 },
  ];
  const STARTED_AT = Date.now() - 5.2 * HOUR;
  const HISTORY_MINUTES = 48 * 60;
  const HISTORY_HOURS = 30 * 24;
  const APPLY_DELAY_MS = 1500;
  const DEFAULTS = { max_body_bytes: 1073741824, min_length: 8, scan_cache_entries: 200000, memory_limit_mib: 256, request_ttl_seconds: 3600 };
  // The rule IDs of gitleaks v8.30.1, which the plugin uses.
  const GITLEAKS_RULES = [
    '1password-secret-key', '1password-service-account-token', 'adafruit-api-key', 'adobe-client-id',
    'adobe-client-secret', 'age-secret-key', 'airtable-api-key', 'airtable-personnal-access-token',
    'algolia-api-key', 'alibaba-access-key-id', 'alibaba-secret-key', 'anthropic-admin-api-key', 'anthropic-api-key',
    'artifactory-api-key', 'artifactory-reference-token', 'asana-client-id', 'asana-client-secret',
    'atlassian-api-token', 'authress-service-client-access-key', 'aws-access-token',
    'aws-amazon-bedrock-api-key-long-lived', 'aws-amazon-bedrock-api-key-short-lived', 'azure-ad-client-secret',
    'beamer-api-token', 'bitbucket-client-id', 'bitbucket-client-secret', 'bittrex-access-key', 'bittrex-secret-key',
    'cisco-meraki-api-key', 'clickhouse-cloud-api-secret-key', 'clojars-api-token', 'cloudflare-api-key',
    'cloudflare-global-api-key', 'cloudflare-origin-ca-key', 'codecov-access-token', 'cohere-api-token',
    'coinbase-access-token', 'confluent-access-token', 'confluent-secret-key', 'contentful-delivery-api-token',
    'curl-auth-header', 'curl-auth-user', 'databricks-api-token', 'datadog-access-token',
    'defined-networking-api-token', 'digitalocean-access-token', 'digitalocean-pat', 'digitalocean-refresh-token',
    'discord-api-token', 'discord-client-id', 'discord-client-secret', 'doppler-api-token', 'droneci-access-token',
    'dropbox-api-token', 'dropbox-long-lived-api-token', 'dropbox-short-lived-api-token', 'duffel-api-token',
    'dynatrace-api-token', 'easypost-api-token', 'easypost-test-api-token', 'etsy-access-token',
    'facebook-access-token', 'facebook-page-access-token', 'facebook-secret', 'fastly-api-token',
    'finicity-api-token', 'finicity-client-secret', 'finnhub-access-token', 'flickr-access-token',
    'flutterwave-encryption-key', 'flutterwave-public-key', 'flutterwave-secret-key', 'flyio-access-token',
    'frameio-api-token', 'freemius-secret-key', 'freshbooks-access-token', 'gcp-api-key', 'generic-api-key',
    'github-app-token', 'github-fine-grained-pat', 'github-oauth', 'github-pat', 'github-refresh-token',
    'gitlab-cicd-job-token', 'gitlab-deploy-token', 'gitlab-feature-flag-client-token', 'gitlab-feed-token',
    'gitlab-incoming-mail-token', 'gitlab-kubernetes-agent-token', 'gitlab-oauth-app-secret', 'gitlab-pat',
    'gitlab-pat-routable', 'gitlab-ptt', 'gitlab-rrt', 'gitlab-runner-authentication-token',
    'gitlab-runner-authentication-token-routable', 'gitlab-scim-token', 'gitlab-session-cookie',
    'gitter-access-token', 'gocardless-api-token', 'grafana-api-key', 'grafana-cloud-api-token',
    'grafana-service-account-token', 'harness-api-key', 'hashicorp-tf-api-token', 'hashicorp-tf-password',
    'heroku-api-key', 'heroku-api-key-v2', 'hubspot-api-key', 'huggingface-access-token',
    'huggingface-organization-api-token', 'infracost-api-token', 'intercom-api-key', 'intra42-client-secret',
    'jfrog-api-key', 'jfrog-identity-token', 'jwt', 'jwt-base64', 'kraken-access-token', 'kubernetes-secret-yaml',
    'kucoin-access-token', 'kucoin-secret-key', 'launchdarkly-access-token', 'linear-api-key',
    'linear-client-secret', 'linkedin-client-id', 'linkedin-client-secret', 'lob-api-key', 'lob-pub-api-key',
    'looker-client-id', 'looker-client-secret', 'mailchimp-api-key', 'mailgun-private-api-token', 'mailgun-pub-key',
    'mailgun-signing-key', 'mapbox-api-token', 'mattermost-access-token', 'maxmind-license-key',
    'messagebird-api-token', 'messagebird-client-id', 'microsoft-teams-webhook', 'netlify-access-token',
    'new-relic-browser-api-token', 'new-relic-insert-key', 'new-relic-user-api-id', 'new-relic-user-api-key',
    'notion-api-token', 'npm-access-token', 'nuget-config-password', 'nytimes-access-token',
    'octopus-deploy-api-key', 'okta-access-token', 'openai-api-key', 'openshift-user-token', 'perplexity-api-key',
    'pkcs12-file', 'plaid-api-token', 'plaid-client-id', 'plaid-secret-key', 'planetscale-api-token',
    'planetscale-oauth-token', 'planetscale-password', 'postman-api-token', 'prefect-api-token', 'private-key',
    'privateai-api-token', 'pulumi-api-token', 'pypi-upload-token', 'rapidapi-access-token', 'readme-api-token',
    'rubygems-api-token', 'scalingo-api-token', 'sendbird-access-id', 'sendbird-access-token', 'sendgrid-api-token',
    'sendinblue-api-token', 'sentry-access-token', 'sentry-org-token', 'sentry-user-token',
    'settlemint-application-access-token', 'settlemint-personal-access-token', 'settlemint-service-access-token',
    'shippo-api-token', 'shopify-access-token', 'shopify-custom-access-token', 'shopify-private-app-access-token',
    'shopify-shared-secret', 'sidekiq-secret', 'sidekiq-sensitive-url', 'slack-app-token', 'slack-bot-token',
    'slack-config-access-token', 'slack-config-refresh-token', 'slack-legacy-bot-token', 'slack-legacy-token',
    'slack-legacy-workspace-token', 'slack-user-token', 'slack-webhook-url', 'snyk-api-token', 'sonar-api-token',
    'sourcegraph-access-token', 'square-access-token', 'squarespace-access-token', 'stripe-access-token',
    'sumologic-access-id', 'sumologic-access-token', 'telegram-bot-api-token', 'travisci-access-token',
    'twilio-api-key', 'twitch-api-token', 'twitter-access-secret', 'twitter-access-token', 'twitter-api-key',
    'twitter-api-secret', 'twitter-bearer-token', 'typeform-api-token', 'vault-batch-token', 'vault-service-token',
    'yandex-access-token', 'yandex-api-key', 'yandex-aws-access-token', 'zendesk-secret-key',
  ];
  // The bundled rulesets, by name, with the IDs of their rules.
  const BUNDLED = {
    gitleaks: GITLEAKS_RULES,
    secretguard: [
      'sk-prefixed-key', 'jwt-any-boundary', 'url-credentials', 'private-key',
      'google-oauth-client-secret', 'secret-hex64', 'password-assignment', 'generic-assignment',
    ],
    'secretguard-watch': ['assignment', 'high-entropy'],
  };
  const DEFAULT_RULESETS = { replace: ['gitleaks', 'secretguard'], allow: [], watch: ['secretguard-watch'] };
  const SECTIONS = ['replace', 'allow', 'watch'];
  // A pattern that stands for the key name watch rule.
  const WATCH_ASSIGNMENT = /(?:passw(?:or)?d|secret|token|api[_-]?key)[a-z0-9_.-]*["']?\s*[:=]\s*["']?([^\s"'`,;]{6,})/gi;
  // In the demo, the key files that exist. With ?broken, the configured file is missing.
  const KEY_FILES = new Set(BROKEN ? [] : ['/run/secrets/secretguard/key']);
  const OWN_KEY = '/CLIProxyAPI/plugins/data/secretguard/key';

  let etag = 1;
  let config = {
    enabled: true,
    priority: 100,
    key_file: '/run/secrets/secretguard/key',
    show_recent_secrets: true,
    rules: {
      replace: {
        rulesets: [{ name: 'gitleaks', disabled: ['generic-api-key'] }, { name: 'secretguard' }],
        extra: [{ id: 'internal-token', regex: '\\b(itk_[A-Za-z0-9]{32})\\b', secret_group: 1, keywords: ['itk_'], entropy: 3 }],
      },
      allow: { extra: [{ id: 'test-keys', regex: 'sk-test-[A-Za-z0-9]+' }] },
      watch: { extra: [{ id: 'build-ticket', regex: '\\bBT-([A-Za-z0-9]{12,})', secret_group: 1, keywords: ['bt-'] }] },
    },
    webhooks: [
      { url: 'https://discord.com/api/webhooks/demo/token', format: 'discord', show_masked_values: true },
      { url: 'https://hooks.example.com/secretguard', events: ['protection_lost', 'secrets_sent_unchanged'] },
    ],
  };
  let recentItems = [];
  let conflictShown = false;
  let expireShown = false;
  const applied = { generation: 0, at: new Date(STARTED_AT).toISOString(), error: '', effective: null, rules: [], key: null };
  applyConfig(config);

  // Go regular expressions in JavaScript: flag groups such as (?i) become
  // flags, and (?P<name> becomes (?<name>.
  function goRegExp(pattern, anchored = false) {
    let flags = '';
    let source = pattern.replace(/^\(\?([imsU]+)\)/, (_match, groupFlags) => {
      flags = groupFlags.replace('U', '');
      return '';
    });
    source = source.replaceAll('(?P<', '(?<');
    return new RegExp(anchored ? `^(?:${source})$` : source, `${flags}g`);
  }

  // bundledToml makes the TOML of a bundled ruleset. The demo has the rule
  // IDs only: the plugin sends the real rules.
  function bundledToml(name) {
    const ids = BUNDLED[name];
    if (!ids) return null;
    const rules = ids.map((id) => `[[rules]]\nid = "${id}"\ndescription = "Demo copy: the plugin sends the real rule."\nregex = '''${id}-[A-Za-z0-9]{20}'''\n`);
    return `title = "${name}"\n\n${rules.join('\n')}`;
  }

  // rulesetIds reads the rule IDs of a ruleset. The demo reads only the id
  // lines of the TOML.
  function rulesetIds(ruleset) {
    if (!ruleset.toml?.trim()) return BUNDLED[ruleset.name] ?? null;
    return [...ruleset.toml.matchAll(/^\s*id\s*=\s*["']([^"']+)["']/gm)].map((match) => match[1]);
  }

  function rulesetsOf(candidate, section) {
    const rulesets = candidate.rules?.[section]?.rulesets;
    return Array.isArray(rulesets) ? rulesets : DEFAULT_RULESETS[section].map((name) => ({ name }));
  }

  function validateConfig(candidate) {
    const errors = [];
    const fail = (field, message) => errors.push({ field, message });
    for (const name of Object.keys(DEFAULTS)) {
      if (candidate[name] !== undefined && candidate[name] < 0) fail(name, 'Must be 0 or more. 0 or an empty value means the default.');
    }
    if (candidate.key_file && !KEY_FILES.has(candidate.key_file)) {
      fail('key_file', `Cannot read key_file ${candidate.key_file}: no such file or directory`);
    }
    // checkRule reports the first problem of one rule, as detect.CheckRule does.
    const checkRule = (rule, field) => {
      if (!rule.id) return fail(field('id'), 'Needs an id.');
      if (!rule.regex) return fail(field('regex'), 'Needs a regex.');
      let groups = 0;
      try {
        groups = new RegExp(`${goRegExp(rule.regex).source}|`).exec('').length - 1;
      } catch (error) {
        return fail(field('regex'), error.message);
      }
      if ((rule.secret_group ?? 0) > groups) return fail(field('secret_group'), `Secret_group ${rule.secret_group} does not exist: the regex has ${groups} capture groups.`);
      if ((rule.entropy ?? 0) < 0 || (rule.entropy ?? 0) > 8) return fail(field('entropy'), 'Entropy must be from 0 to 8 bits per character.');
      return true;
    };
    const names = new Set();
    const extraIds = new Set();
    for (const section of SECTIONS) {
      (candidate.rules?.[section]?.rulesets ?? []).forEach((ruleset, index) => {
        const field = (name) => `rules.${section}.rulesets.${index}.${name}`;
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(ruleset.name ?? '') || ruleset.name === 'extra') fail(field('name'), 'The name must start with a small letter or a digit, and have only small letters, digits, dots, dashes, and underscores.');
        else if (names.has(ruleset.name)) fail(field('name'), `Another ruleset has the name "${ruleset.name}".`);
        names.add(ruleset.name);
        const ids = rulesetIds(ruleset);
        if (!ids) return fail(field('toml'), 'Needs the TOML of its rules: only gitleaks, secretguard, secretguard-watch come with the plugin.');
        if (!ids.length) return fail(field('toml'), 'The TOML has no [[rules]].');
        (ruleset.disabled ?? []).forEach((id, disabledIndex) => {
          if (!ids.includes(id)) fail(`${field('disabled')}.${disabledIndex}`, `The ruleset has no rule with the ID "${id}".`);
        });
        return true;
      });
      (candidate.rules?.[section]?.extra ?? []).forEach((rule, index) => {
        const field = (name) => `rules.${section}.extra.${index}.${name}`;
        if (checkRule(rule, field) !== true) return;
        if (extraIds.has(rule.id)) fail(field('id'), `Another extra rule has the ID "${rule.id}".`);
        extraIds.add(rule.id);
      });
    }
    (candidate.webhooks ?? []).forEach((webhook, index) => {
      const urlError = demoUrlError(webhook.url);
      if (urlError) fail(`webhooks.${index}.url`, urlError);
    });
    return errors;
  }

  // replaceRules lists the replace rules of valid settings, as the status
  // has them.
  function replaceRules(candidate) {
    const rules = [];
    for (const ruleset of rulesetsOf(candidate, 'replace')) {
      const disabled = new Set(ruleset.disabled ?? []);
      for (const id of rulesetIds(ruleset)) rules.push({ id: `${ruleset.name}/${id}`, ruleset: ruleset.name, disabled: disabled.has(id) });
    }
    for (const rule of candidate.rules?.replace?.extra ?? []) rules.push({ id: `extra/${rule.id}`, ruleset: 'extra', disabled: false });
    return rules;
  }

  // The plugin reads config.yaml a moment after a save, as CLIProxyAPI does.
  function applyConfig(candidate) {
    const errors = validateConfig(candidate);
    applied.generation += 1;
    applied.at = new Date().toISOString();
    applied.key = candidate.key_file ? { source: 'file', path: candidate.key_file } : { source: 'own', path: OWN_KEY };
    if (errors.length) {
      applied.error = errors[0].message.replace(/^Cannot/, 'cannot');
      applied.effective = null;
      applied.rules = [];
      return;
    }
    applied.error = '';
    applied.effective = {
      ...DEFAULTS,
      ...Object.fromEntries(Object.keys(DEFAULTS).filter((name) => candidate[name] > 0).map((name) => [name, candidate[name]])),
      key_file: candidate.key_file ?? '',
      show_recent_secrets: candidate.show_recent_secrets === true,
    };
    applied.rules = replaceRules(candidate);
    // As in the plugin: off, or broken settings, forget the list. On fills it
    // as if new requests came in.
    if (!applied.effective.show_recent_secrets) recentItems = [];
    else if (recentItems.length === 0) recentItems = sampleRecent();
  }

  // Placeholder IDs are made here, so the source holds no placeholder that the
  // gateway in front of a model API would restore.
  function placeholderID(seed) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let id = '';
    for (let index = 0; index < 24; index += 1) id += letters[Math.floor(noise(seed * 97 + index) * 32)];
    return id;
  }

  function sampleRecent() {
    const MINUTE = 60 * 1000;
    const samples = [
      { rule: 'gitleaks/github-pat', head: 'gh' + 'p_', tail: 'x9Q2', length: 40, requests: 37, first: 48, last: 0.2, exposed: 46, exposedIn: ['thinking'], context: 'GITHUB_TOKEN' },
      { rule: 'secretguard/sk-prefixed-key', head: 'sk-p', tail: 'u8Zq', length: 164, requests: 212, first: 55, last: 0.1 },
      { rule: 'secretguard/url-credentials', head: 'pg', tail: 'w0', length: 18, requests: 64, first: 31, last: 1.5 },
      { rule: 'gitleaks/aws-access-token', head: 'AK', tail: 'Q7', length: 20, requests: 12, first: 22, last: 6, context: 'AWS_ACCESS_KEY_ID' },
      // generic-api-key is off in the demo settings.
      { rule: 'gitleaks/generic-api-key', head: '9f3a', tail: 'c21e', length: 40, requests: 5, first: 14, last: 9, notReplaced: 'rule_off', context: 'X_API_KEY' },
      { rule: 'secretguard-watch/assignment', head: 'T', tail: 'x', length: 12, requests: 18, first: 26, last: 0.4, notReplaced: 'watch', context: 'DB_PASSWORD' },
      { rule: 'secretguard-watch/high-entropy', head: 'a8Kq', tail: 'Zp3m', length: 43, requests: 4, first: 17, last: 3 },
      { rule: 'extra/build-ticket', head: 'Q7', tail: 'm2', length: 16, requests: 2, first: 9, last: 8, notReplaced: 'watch' },
      { rule: 'secretguard/private-key', head: '', tail: '', length: 1704, requests: 3, first: 12, last: 11 },
      { rule: 'secretguard/jwt-any-boundary', head: 'eyJh', tail: 'Qssw', length: 212, requests: 8, first: 40, last: 27, exposed: 39, exposedIn: ['reasoning_content', 'thinking'] },
      // Rows stay for the whole run: these were last seen hours ago.
      { rule: 'gitleaks/stripe-access-token', head: 'sk_l', tail: 'R2dQ', length: 107, requests: 21, first: 290, last: 183, context: 'STRIPE_SECRET_KEY' },
      { rule: 'secretguard-watch/assignment', head: 'h', tail: 'q', length: 14, requests: 3, first: 241, last: 236, context: 'SMTP_PASSWORD' },
    ];
    return samples.map((sample, index) => {
      const id = placeholderID(index + 1);
      // The bundled watch rules never replace: their rows have no placeholder.
      const notReplaced = sample.notReplaced ?? (sample.rule.startsWith('secretguard-watch/') ? 'watch' : '');
      return {
        id: `[[SECRET_${id}]]`,
        placeholder: notReplaced ? '' : `[[SECRET_${id.slice(0, 8)}]]`,
        not_replaced: notReplaced,
        context: sample.context ?? '',
        rule: sample.rule,
        head: sample.head,
        tail: sample.tail,
        length: sample.length,
        requests: sample.requests,
        first_seen: new Date(Date.now() - sample.first * MINUTE).toISOString(),
        last_seen: new Date(Date.now() - sample.last * MINUTE).toISOString(),
        exposed: Boolean(sample.exposed),
        exposed_at: sample.exposed ? new Date(Date.now() - sample.exposed * MINUTE).toISOString() : null,
        exposed_in: sample.exposedIn ?? [],
        // Only the demo keeps the seen times in the item: the plugin keeps
        // them inside and sends in_window.
        seen: seenRanges(index, sample.first, sample.last),
      };
    });
  }

  // seenRanges picks minutes between the first and the last time a sample
  // was seen, as [from, to) seconds that join neighbor minutes, as the plugin
  // keeps them.
  function seenRanges(index, firstAgo, lastAgo) {
    const now = Math.floor(Date.now() / 60000);
    const ranges = [];
    for (let ago = Math.floor(firstAgo); ago >= Math.floor(lastAgo); ago -= 1) {
      const isEnd = ago === Math.floor(firstAgo) || ago === Math.floor(lastAgo);
      if (!isEnd && noise(index * 1000 + ago) <= 0.55) continue;
      const minute = (now - ago) * 60;
      const last = ranges[ranges.length - 1];
      if (last && last[1] === minute) last[1] = minute + 60;
      else ranges.push([minute, minute + 60]);
    }
    return ranges;
  }

  // recentList answers as the plugin does: with a window, each item tells
  // whether a request held it then. Older than 48 hours, whole hours match.
  function recentList(window = null) {
    const enabled = Boolean(applied.effective?.show_recent_secrets);
    const fineFrom = (Math.floor(Date.now() / 60000) - HISTORY_MINUTES + 1) * 60;
    const widen = ([from, to]) => (from < fineFrom ? [Math.floor(from / 3600) * 3600, Math.ceil(to / 3600) * 3600] : [from, to]);
    const items = [...recentItems]
      .sort((left, right) => Number(right.exposed) - Number(left.exposed) || right.last_seen.localeCompare(left.last_seen))
      .map(({ seen, ...item }) => ({
        ...item,
        in_window: Boolean(window) && seen.map(widen).some(([from, to]) => from < window.to && to > window.from),
      }));
    // The demo list started with the run, and the watch rules filled their
    // kind once.
    return {
      enabled,
      since: enabled ? new Date(STARTED_AT).toISOString() : null,
      limits: { exposed: 100, replaced: 300, not_replaced: 100 },
      dropped: { exposed: 0, replaced: 0, not_replaced: enabled ? 37 : 0 },
      items: enabled ? items : [],
    };
  }

  // Deterministic noise: the same minute always gets the same values.
  function noise(seed) {
    let value = (seed * 2654435761) >>> 0;
    value ^= value >>> 15;
    value = Math.imul(value, 2246822507) >>> 0;
    value ^= value >>> 13;
    value = Math.imul(value, 3266489909) >>> 0;
    return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
  }

  // Shares of the replaced secrets per rule.
  const RULE_SHARES = [
    ['secretguard/sk-prefixed-key', 412], ['secretguard/url-credentials', 187], ['gitleaks/github-pat', 96], ['secretguard/jwt-any-boundary', 58],
    ['gitleaks/aws-access-token', 31], ['secretguard/private-key', 12], ['gitleaks/slack-webhook-url', 9], ['extra/internal-token', 7],
    ['gitleaks/stripe-access-token', 4], ['gitleaks/gcp-api-key', 3], ['gitleaks/npm-access-token', 2], ['gitleaks/openai-api-key', 2],
    ['gitleaks/anthropic-api-key', 1], ['gitleaks/linear-api-key', 1],
  ];
  const SHARE_TOTAL = RULE_SHARES.reduce((total, [, weight]) => total + weight, 0);

  function pickRule(seed) {
    let point = noise(seed) * SHARE_TOTAL;
    for (const [rule, weight] of RULE_SHARES) {
      point -= weight;
      if (point < 0) return rule;
    }
    return RULE_SHARES[0][0];
  }

  const minuteCache = new Map();
  function minuteBucket(minute) {
    if (minuteCache.has(minute)) return minuteCache.get(minute);
    const date = new Date(minute * 60000);
    const hour = date.getHours() + date.getMinutes() / 60;
    // Busy in work hours, quiet at night.
    const daylight = Math.max(0, Math.sin(((hour - 7) / 14) * Math.PI));
    const burst = noise(minute + 7) > 0.97 ? 2 + noise(minute + 11) * 3 : 1;
    const scanned = Math.round((1 + daylight * 16 * (0.6 + noise(minute) * 0.8)) * burst);
    const withSecrets = Math.round(scanned * (0.04 + noise(minute + 3) * 0.08));
    const rules = {};
    for (let index = 0; index < Math.round(withSecrets * 1.44); index += 1) {
      const rule = pickRule(minute * 31 + index);
      rules[rule] = (rules[rule] ?? 0) + 1;
    }
    const blocked = noise(minute + 5) > 0.996 ? 1 + Math.round(noise(minute + 9) * 2) : 0;
    const large = noise(minute + 13) > 0.993;
    const memory = (34 + daylight * 18 + noise(minute + 17) * 10 + (large ? 90 + noise(minute + 19) * 70 : 0)) * 1024 * 1024;
    // Since a secret got into thinking text about 46 minutes ago, the session
    // that holds it sends it again with most requests.
    const minutesAgo = Math.floor(Date.now() / 60000) - minute;
    // Several agents of that session can send it in one minute.
    const exposed = minutesAgo <= 46 && noise(minute + 29) > 0.35 ? 1 + Math.floor(noise(minute + 37) ** 2 * 4) : 0;
    // The parts of the memory: a large request fills the heap with its copies.
    const MIB = 1024 * 1024;
    const runtime = (8 + noise(minute + 23) * 2) * MIB;
    const data = 15.2 * MIB;
    // The cache fills over each run, to the size that the status shows.
    const cacheBytes = Math.min(61250, 20000 + Math.max(0, minute - runStartMinute(minute)) * 23) * 176;
    const rest = Math.max(0, memory - runtime - data - cacheBytes);
    const requests = rest * (large ? 0.8 : 0.35 + noise(minute + 31) * 0.3);
    const free = rest - requests;
    const bucket = { scanned, withSecrets, rules, blocked, memory, exposed, requests, cacheBytes, data, free, runtime };
    minuteCache.set(minute, bucket);
    return bucket;
  }

  const startMinute = Math.ceil(STARTED_AT / 60000);
  const minuteAgo = (hours) => Math.floor((Date.now() - hours * HOUR) / 60000);
  // The [first, last] minutes of each run, the current one last.
  const runMinutes = () => [...RUNS.map((run) => [minuteAgo(run.from), minuteAgo(run.to)]), [startMinute, Math.floor(Date.now() / 60000)]];
  function runStartMinute(minute) {
    return runMinutes().findLast(([first]) => first <= minute)?.[0] ?? minute;
  }
  const isRunning = (minute) => runMinutes().some(([first, last]) => minute >= first && minute <= last);

  function completeMinutes(fromMinute = startMinute) {
    const lastMinute = Math.floor(Date.now() / 60000) - 1;
    const minutes = [];
    for (let minute = fromMinute; minute <= lastMinute; minute += 1) minutes.push(minute);
    return minutes;
  }

  const EMPTY_BUCKET = { scanned: 0, withSecrets: 0, rules: {}, blocked: 0, exposed: 0, requests: 0, cacheBytes: 0, data: 0, free: 0, runtime: 0 };
  const memoryOf = (bucket) => ['requests', 'cacheBytes', 'data', 'free', 'runtime'].reduce((total, key) => total + Math.round(bucket[key]), 0);

  // hourBucket sums the minutes of an hour in which a run ran, and keeps the
  // highest memory of them.
  const hourCache = new Map();
  function hourBucket(hour) {
    if (hourCache.has(hour)) return hourCache.get(hour);
    const sum = { ...EMPTY_BUCKET, rules: {} };
    let highest = -1;
    for (let minute = hour * 60; minute < hour * 60 + 60; minute += 1) {
      if (!isRunning(minute)) continue;
      const bucket = minuteBucket(minute);
      for (const key of ['scanned', 'withSecrets', 'blocked', 'exposed']) sum[key] += bucket[key];
      for (const [rule, count] of Object.entries(bucket.rules)) sum.rules[rule] = (sum.rules[rule] ?? 0) + count;
      if (memoryOf(bucket) > highest) {
        highest = memoryOf(bucket);
        for (const key of ['requests', 'cacheBytes', 'data', 'free', 'runtime']) sum[key] = bucket[key];
      }
    }
    hourCache.set(hour, sum);
    return sum;
  }

  // buildHistory makes a history of units of interval seconds, as the plugin
  // does. Units without a run hold 0, and stopped lists them.
  function buildHistory(units, interval, bucketOf, ran) {
    const buckets = units.map((unit) => (ran(unit) ? bucketOf(unit) : EMPTY_BUCKET));
    const ruleHits = {};
    buckets.forEach((bucket, offset) => {
      for (const [rule, count] of Object.entries(bucket.rules)) (ruleHits[rule] ??= []).push([offset, count]);
    });
    const stopped = [];
    units.forEach((unit, offset) => {
      if (ran(unit)) return;
      const last = stopped[stopped.length - 1];
      if (last && last[1] === offset) last[1] = offset + 1;
      else stopped.push([offset, offset + 1]);
    });
    return {
      interval_seconds: interval,
      start: units[0] * interval,
      stopped,
      requests_scanned: buckets.map((bucket) => bucket.scanned),
      requests_with_secrets: buckets.map((bucket) => bucket.withSecrets),
      requests_exposed: buckets.map((bucket) => bucket.exposed),
      requests_blocked: buckets.map((bucket) => bucket.blocked),
      memory_bytes_max: buckets.map(memoryOf),
      memory_requests_bytes: buckets.map((bucket) => Math.round(bucket.requests)),
      memory_cache_bytes: buckets.map((bucket) => Math.round(bucket.cacheBytes)),
      memory_data_bytes: buckets.map((bucket) => Math.round(bucket.data)),
      memory_free_bytes: buckets.map((bucket) => Math.round(bucket.free)),
      memory_runtime_bytes: buckets.map((bucket) => Math.round(bucket.runtime)),
      rule_hits: ruleHits,
    };
  }

  // history keeps the last seconds of the minute history, as the plugin does
  // for the range query of the status. It goes back across the stops.
  function history(seconds) {
    const minutes = completeMinutes(runMinutes()[0][0]).slice(-Math.min(HISTORY_MINUTES, Math.ceil(seconds / 60)));
    return buildHistory(minutes, 60, minuteBucket, isRunning);
  }

  // hourlyHistory is the hour history, which the plugin sends only for a
  // range above the minute history.
  function hourlyHistory(seconds) {
    if (seconds <= HISTORY_MINUTES * 60) return undefined;
    const lastHour = Math.floor(Date.now() / HOUR) - 1;
    const firstHour = Math.max(Math.floor(runMinutes()[0][0] / 60), lastHour - Math.min(HISTORY_HOURS, Math.ceil(seconds / 3600)) + 1);
    const hours = [];
    for (let hour = firstHour; hour <= lastHour; hour += 1) hours.push(hour);
    const ran = (hour) => runMinutes().some(([first, last]) => first <= hour * 60 + 59 && last >= hour * 60);
    return buildHistory(hours, 3600, hourBucket, ran);
  }

  function totals() {
    const sums = { scanned: 0, withSecrets: 0, blocked: 0, exposed: 0, rules: {} };
    for (const minute of completeMinutes()) {
      const bucket = minuteBucket(minute);
      sums.scanned += bucket.scanned;
      sums.withSecrets += bucket.withSecrets;
      sums.blocked += bucket.blocked;
      sums.exposed += bucket.exposed;
      for (const [rule, count] of Object.entries(bucket.rules)) sums.rules[rule] = (sums.rules[rule] ?? 0) + count;
    }
    return sums;
  }

  const cache = { entries: 61250, hits: 412904, misses: 65311 };
  const iso = (millisecondsAgo) => new Date(Date.now() - millisecondsAgo).toISOString();
  // Newest first, as the plugin sends them.
  const stops = RUNS.map((run) => ({
    started_at: iso(run.from * HOUR),
    stopped_at: iso(run.to * HOUR),
    clean: run.clean,
    requests_cut: run.cut,
    requests_cut_with_secrets: run.cutWithSecrets,
  })).reverse();

  function status(historySeconds) {
    const sums = totals();
    const secretsReplaced = Object.values(sums.rules).reduce((total, count) => total + count, 0);
    cache.hits += Math.floor(Math.random() * 40);
    cache.misses += Math.floor(Math.random() * 6);
    cache.entries = Math.min(200000, cache.entries + Math.floor(Math.random() * 6));
    const effective = applied.effective;
    const rules = applied.rules.map((rule) => ({ ...rule, hits: sums.rules[rule.id] ?? 0 }));
    const listed = new Set(rules.map((rule) => rule.id));
    for (const id of Object.keys(sums.rules).sort()) {
      if (!listed.has(id)) rules.push({ id, ruleset: 'removed', disabled: false, hits: sums.rules[id] });
    }
    const limit = (effective?.memory_limit_mib ?? 256) * 1024 * 1024;
    return {
      version: '0.4.0',
      started_at: new Date(STARTED_AT).toISOString(),
      now: new Date().toISOString(),
      config: { ok: !applied.error, error: applied.error, generation: applied.generation, applied_at: applied.at, key: applied.key, effective },
      counters: {
        requests_scanned: sums.scanned,
        requests_with_secrets: sums.withSecrets,
        secrets_replaced: secretsReplaced,
        requests_exposed: sums.exposed,
        blocked: { secretguard_malformed_json: sums.blocked, secretguard_internal: applied.error ? 42 : 0 },
        restored_response: Math.round(secretsReplaced * 0.13),
        restored_stream: Math.round(secretsReplaced * 1.09),
        canceled: Math.round(sums.scanned * 0.002),
        expired: 0,
      },
      memory: {
        in_flight: 4 + Math.floor(Math.random() * 3),
        in_flight_with_secrets: 1 + Math.floor(Math.random() * 2),
        memory_bytes: Math.round((38 + Math.random() * 6) * 1024 * 1024),
        memory_limit_bytes: limit,
        cache: { ...cache, capacity: effective?.scan_cache_entries ?? 200000, bytes: cache.entries * 176 },
      },
      history: history(historySeconds),
      hourly_history: hourlyHistory(historySeconds),
      rules,
      stops: { error: '', items: stops },
      recent_secrets: {
        enabled: Boolean(applied.effective?.show_recent_secrets),
        count: recentItems.length,
        exposed: recentItems.filter((item) => item.exposed).length,
        not_replaced: recentItems.filter((item) => item.not_replaced).length,
      },
      webhooks: demoWebhooks(),
    };
  }

  // demoUrlError tells what is wrong with a webhook URL, or returns '', as
  // checkURL in the plugin does. webhookUrlError in settings-model.js has
  // the same rules: this script is not a module, so it cannot import it.
  function demoUrlError(text) {
    if (typeof text !== 'string' || !text.trim()) return 'Enter the URL of the webhook.';
    if (/\s/.test(text)) return 'Remove the spaces from the URL.';
    if (new TextEncoder().encode(text).length > 2048) return 'The URL is longer than 2048 characters.';
    if (/^https?:\/\//i.test(text) && !/%(?![0-9a-f]{2})/i.test(text.replace(/^([^?#]*)\?[^#]*/, '$1'))) {
      try {
        if (new URL(text).host) return '';
      } catch {
        // The message below says what a URL needs.
      }
    }
    return 'Enter a URL that starts with https:// or http://.';
  }

  // demoUrl parses a webhook URL that the plugin takes, or returns null.
  function demoUrl(text) {
    return demoUrlError(text) ? null : new URL(text);
  }

  // demoWebhooks shows the webhooks of the settings by their host, as the
  // plugin does. The second one fails, to show the last error.
  function demoWebhooks() {
    const minute = 60 * 1000;
    return (config.webhooks ?? []).map((webhook, index) => {
      const url = demoUrl(webhook.url);
      return {
        url: url ? `${url.protocol}//${url.host}${url.pathname !== '/' || url.search ? '/…' : ''}` : '…',
        format: webhook.format ?? 'json',
        events: webhook.events ?? [],
        show_masked_values: webhook.show_masked_values === true,
        sent: index === 0 ? 14 : 2,
        failed: index === 0 ? 0 : 3,
        dropped: 0,
        queued: 0,
        last_sent_at: new Date(Date.now() - (index === 0 ? 4 : 90) * minute).toISOString(),
        last_error: index === 0 ? '' : 'the webhook answered 404 Not Found: {"message": "Unknown Webhook"}',
        last_error_at: index === 0 ? null : new Date(Date.now() - 2 * minute).toISOString(),
      };
    });
  }

  // The test endpoint, with a few patterns that stand for the bundled rules,
  // and the number of the capture group that holds the secret.
  const SAMPLE_PATTERNS = [
    ['gitleaks/github-pat', /ghp_[A-Za-z0-9]{36}/g, 0],
    ['gitleaks/aws-access-token', /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/g, 0],
    ['secretguard/sk-prefixed-key', /\bsk-[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]*/g, 0],
    ['secretguard/jwt-any-boundary', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, 0],
    ['secretguard/google-oauth-client-secret', /\bGOCSPX-[A-Za-z0-9_-]{24,}/g, 0],
    ['secretguard/secret-hex64', /secret[\w .-]{0,30}?[^\w]{0,5}\b([0-9a-f]{64})\b/gi, 1],
    ['secretguard/password-assignment', /(?:passw(?:or)?d|[_.-]pwd)[a-z0-9_.-]*["']?(?:[ \t]*=|:)[ \t]*["']?([^\s"'`,;<>(){}[\]\\]*[^\sA-Za-z_.\-"'`,;<>(){}[\]\\][^\s"'`,;<>(){}[\]\\]*)/gi, 1],
    ['secretguard/generic-assignment', /(?:token|secret|key|TOKEN|SECRET|KEY)[\w.-]{0,20}["']?\s*[:=]\s*["']?((?=[\w.=-]*\d)(?=[\w.=-]*[a-z])(?=[\w.=-]*[A-Z])[\w.=-]{16,})/g, 1],
  ];

  function matches(value, rules, prefix) {
    const found = [];
    for (const rule of rules) {
      for (const match of value.matchAll(goRegExp(rule.regex))) {
        const secret = match[rule.secret_group ?? 0];
        if (secret) found.push([`${prefix}/${rule.id}`, secret]);
      }
    }
    return found;
  }

  function test(candidate, value) {
    const errors = validateConfig(candidate);
    if (errors.length) return { ok: false, errors, findings: [] };
    const rules = replaceRules(candidate);
    const off = new Set(rules.filter((rule) => rule.disabled).map((rule) => rule.id));
    const known = new Set(rules.map((rule) => rule.id));
    const found = new Map();
    const watched = [];
    for (const [rule, pattern, group] of SAMPLE_PATTERNS) {
      if (!known.has(rule)) continue;
      for (const match of value.matchAll(pattern)) {
        const secret = match[group];
        if (off.has(rule)) watched.push([rule, secret, 'rule_off']);
        else if (!found.has(secret)) found.set(secret, rule);
      }
    }
    for (const [rule, match] of matches(value, candidate.rules?.replace?.extra ?? [], 'extra')) if (!found.has(match)) found.set(match, rule);
    const allowed = matches(value, candidate.rules?.allow?.extra ?? [], 'extra');
    const minimum = candidate.min_length > 0 ? candidate.min_length : DEFAULTS.min_length;
    const findings = [...found].map(([match, rule]) => {
      const allow = allowed.find(([, text]) => text.includes(match));
      if (allow) return { rule, match, replaced: false, reason: 'allowed', allow: allow[0] };
      if (match.length < minimum) return { rule, match, replaced: false, reason: 'too_short' };
      return { rule, match, replaced: true, reason: 'replaced' };
    });
    if (rulesetsOf(candidate, 'watch').some((ruleset) => ruleset.name === 'secretguard-watch' && !ruleset.toml)) {
      for (const match of value.matchAll(WATCH_ASSIGNMENT)) watched.push(['secretguard-watch/assignment', match[1], 'watch']);
    }
    for (const [rule, match] of matches(value, candidate.rules?.watch?.extra ?? [], 'extra')) watched.push([rule, match, 'watch']);
    for (const [rule, match, reason] of watched) {
      if (match && !findings.some((finding) => finding.match === match)) findings.push({ rule, match, replaced: false, reason });
    }
    return { ok: true, errors: [], findings };
  }

  function json(value, init = {}) {
    return new Response(init.status === 304 ? null : JSON.stringify(value), {
      status: init.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  }

  window.fetch = async (input, options = {}) => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    const url = new URL(String(input), 'http://demo.invalid');
    const path = url.pathname;
    const method = (options.method ?? 'GET').toUpperCase();
    const headers = new Headers(options.headers);
    const key = headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
    if (key === 'wrong') return json({ error: 'invalid management key' }, { status: 401 });
    if (path === '/v0/management/secretguard/status') {
      const range = url.searchParams.get('range');
      return json(status(range === null ? HISTORY_HOURS * 3600 : Number(range)));
    }
    if (path === '/v0/management/secretguard/validate' && method === 'POST') {
      const errors = validateConfig(JSON.parse(options.body));
      return json({ ok: errors.length === 0, errors });
    }
    if (path === '/v0/management/secretguard/webhooks/test' && method === 'POST') {
      const webhook = JSON.parse(options.body);
      const urlError = demoUrlError(webhook.url);
      if (urlError) {
        return json({ ok: false, errors: [{ field: 'url', message: urlError }], error: '' });
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      return webhook.url.includes('example.com')
        ? json({ ok: false, errors: [], error: 'the webhook answered 404 Not Found: {"message": "Unknown Webhook"}' })
        : json({ ok: true, errors: [], error: '' });
    }
    if (path === '/v0/management/secretguard/test' && method === 'POST') {
      const request = JSON.parse(options.body);
      return json(test(request.settings, request.value));
    }
    if (path === '/v0/management/secretguard/recent') {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      return json(recentList(from === null ? null : { from: Number(from), to: Number(to) }));
    }
    if (path === '/v0/management/secretguard/rulesets/bundled') {
      const text = bundledToml(url.searchParams.get('name'));
      if (text === null) return json({ error: 'no bundled ruleset has this name' }, { status: 404 });
      return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (path === '/v0/management/secretguard/recent/forget' && method === 'POST') {
      const target = JSON.parse(options.body);
      if (Boolean(target.id) === Boolean(target.all)) return json({ error: 'send {"id": "<id>"} or {"all": true}' }, { status: 400 });
      recentItems = target.all ? [] : recentItems.filter((item) => item.id !== target.id);
      return json(recentList());
    }
    if (path === '/v0/management/secretguard/recent/dismiss' && method === 'POST') {
      const target = JSON.parse(options.body);
      const item = recentItems.find((candidate) => candidate.id === target.id);
      if (!item?.not_replaced) return json({ error: 'send {"id": "<id>"} of a value that was not replaced' }, { status: 400 });
      recentItems = recentItems.filter((candidate) => candidate.id !== item.id);
      return json(recentList());
    }
    if (path === '/v8/management/plugins/store') {
      // The plugin store entry of this plugin, as CLIProxyAPI lists it. The
      // demo runs version 0.4.0.
      const latest = UPDATE ? '0.5.0' : '0.4.0';
      return json({
        plugins_enabled: true,
        plugins: [{ id: 'secretguard', version: latest, installed: true, installed_version: '0.4.0', update_available: UPDATE }],
      });
    }
    if (path === '/v8/management/config/server/shutdown-timeout') return json({ error: 'not_found' }, { status: 404 });
    if (path === '/v8/management/config/plugins') return json({ enabled: true }, { headers: { ETag: `"${etag}"` } });
    if (path === '/v8/management/config/plugins/configs/secretguard') {
      if (method === 'PUT') {
        if (EXPIRE && !expireShown) {
          // The management key changed while the page was open.
          expireShown = true;
          return json({ error: 'invalid management key' }, { status: 401 });
        }
        if (CONFLICT && !conflictShown) {
          // Someone else saved config.yaml in the meantime.
          conflictShown = true;
          etag += 1;
          config = { ...config, min_length: 10, enabled: true };
        }
        if (headers.get('If-Match') !== `"${etag}"`) return json({ error: 'precondition_failed' }, { status: 412 });
        config = JSON.parse(options.body);
        etag += 1;
        const saved = config;
        setTimeout(() => applyConfig(saved), APPLY_DELAY_MS);
        return json({ status: 'ok' }, { headers: { ETag: `"${etag}"` } });
      }
      if (CONFIG_ERROR) return json({ error: 'read_failed' }, { status: 500 });
      return json(config, { headers: { ETag: `"${etag}"` } });
    }
    return json({ error: 'not found' }, { status: 404 });
  };
})();
