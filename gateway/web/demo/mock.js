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
  // The demo opens signed in. "Sign out" shows the key form.
  if (!PARAMETERS.has('gate') && !sessionStorage.getItem('secretguard.managementKey')) {
    sessionStorage.setItem('secretguard.managementKey', 'demo');
  }

  const HOUR = 3600 * 1000;
  // More than 48 hours ago, so every range of the charts is full.
  const STARTED_AT = Date.now() - (50 * HOUR + 12 * 60 * 1000);
  const HISTORY_MINUTES = 48 * 60;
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
  // The built-in watch rules, and a pattern that stands for the key name rule.
  const WATCH_RULES = ['watch-assignment', 'watch-high-entropy'];
  const WATCH_ASSIGNMENT = /(?:passw(?:or)?d|secret|token|api[_-]?key)[a-z0-9_.-]*["']?\s*[:=]\s*["']?([^\s"'`,;]{6,})/gi;
  const BUILTIN_RULES = ['sk-prefixed-key', 'jwt-any-boundary', 'url-credentials'];
  // In the demo, the key files that exist. With ?broken, the configured file is missing.
  const KEY_FILES = new Set(BROKEN ? [] : ['/run/secrets/secretguard/key']);
  const OWN_KEY = '/CLIProxyAPI/plugins/data/secretguard/key';

  let etag = 1;
  let config = {
    enabled: true,
    priority: 100,
    key_file: '/run/secrets/secretguard/key',
    allow: ['sk-test-[A-Za-z0-9]+'],
    disabled_rules: ['generic-api-key'],
    extra_rules: [{ id: 'internal-token', regex: '\\b(itk_[A-Za-z0-9]{32})\\b', secret_group: 1, keywords: ['itk_'], entropy: 3 }],
    show_recent_secrets: true,
    watch_rules: [{ id: 'build-ticket', regex: '\\bBT-([A-Za-z0-9]{12,})', secret_group: 1, keywords: ['bt-'] }],
  };
  let recentItems = [];
  let conflictShown = false;
  let expireShown = false;
  const applied = { generation: 0, at: new Date(STARTED_AT).toISOString(), error: '', effective: null, key: null };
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

  function catalogIDs() {
    return new Set([...GITLEAKS_RULES, ...BUILTIN_RULES]);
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
    (candidate.allow ?? []).forEach((pattern, index) => {
      try {
        goRegExp(pattern, true);
      } catch (error) {
        fail(`allow.${index}`, error.message);
      }
    });
    const known = catalogIDs();
    const disabled = new Set(candidate.disabled_rules ?? []);
    (candidate.disabled_rules ?? []).forEach((id, index) => {
      if (!known.has(id)) fail(`disabled_rules.${index}`, `No rule has the ID "${id}". To stop an extra rule, remove it.`);
    });
    const seen = new Set();
    // checkRule reports the first problem of one rule, as detect.CheckRule does.
    const checkRule = (rule, field) => {
      if (!rule.id) return fail(field('id'), 'Needs an id');
      if (!rule.regex) return fail(field('regex'), 'Needs a regex');
      let groups = 0;
      try {
        groups = new RegExp(`${goRegExp(rule.regex).source}|`).exec('').length - 1;
      } catch (error) {
        return fail(field('regex'), error.message);
      }
      if ((rule.secret_group ?? 0) > groups) return fail(field('secret_group'), `Secret_group ${rule.secret_group} does not exist: the regex has ${groups} capture groups`);
      if ((rule.entropy ?? 0) < 0 || (rule.entropy ?? 0) > 8) return fail(field('entropy'), 'Entropy must be from 0 to 8 bits per character');
      return true;
    };
    (candidate.extra_rules ?? []).forEach((rule, index) => {
      const field = (name) => `extra_rules.${index}.${name}`;
      if (checkRule(rule, field) !== true) return;
      if (seen.has(rule.id)) fail(field('id'), `Another extra rule has the ID "${rule.id}".`);
      else if (known.has(rule.id) && !disabled.has(rule.id)) fail(field('id'), `The rule "${rule.id}" exists already. Use another ID, or turn that rule off first.`);
      seen.add(rule.id);
    });
    const watchSeen = new Set();
    (candidate.watch_rules ?? []).forEach((rule, index) => {
      const field = (name) => `watch_rules.${index}.${name}`;
      if (checkRule(rule, field) !== true) return;
      if (watchSeen.has(rule.id)) fail(field('id'), `Another watch rule has the ID "${rule.id}".`);
      else if (known.has(rule.id) || seen.has(rule.id) || WATCH_RULES.includes(rule.id)) fail(field('id'), `The rule "${rule.id}" exists already. Use another ID.`);
      watchSeen.add(rule.id);
    });
    return errors;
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
      return;
    }
    applied.error = '';
    applied.effective = {
      ...DEFAULTS,
      ...Object.fromEntries(Object.keys(DEFAULTS).filter((name) => candidate[name] > 0).map((name) => [name, candidate[name]])),
      key_file: candidate.key_file ?? '',
      allow: candidate.allow ?? [],
      disabled_rules: candidate.disabled_rules ?? [],
      extra_rules: candidate.extra_rules ?? [],
      show_recent_secrets: candidate.show_recent_secrets === true,
      watch_rules: candidate.watch_rules ?? [],
    };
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
      { rule: 'github-pat', head: 'gh' + 'p_', tail: 'x9Q2', length: 40, requests: 37, first: 48, last: 0.2, exposed: 46, exposedIn: ['thinking'], context: 'GITHUB_TOKEN' },
      { rule: 'sk-prefixed-key', head: 'sk-p', tail: 'u8Zq', length: 164, requests: 212, first: 55, last: 0.1 },
      { rule: 'url-credentials', head: 'pg', tail: 'w0', length: 18, requests: 64, first: 31, last: 1.5 },
      { rule: 'aws-access-token', head: 'AK', tail: 'Q7', length: 20, requests: 12, first: 22, last: 6, context: 'AWS_ACCESS_KEY_ID' },
      // generic-api-key is off in the demo settings.
      { rule: 'generic-api-key', head: '9f3a', tail: 'c21e', length: 40, requests: 5, first: 14, last: 9, notReplaced: 'rule_off', context: 'X_API_KEY' },
      { rule: 'watch-assignment', head: 'T', tail: 'x', length: 12, requests: 18, first: 26, last: 0.4, notReplaced: 'watch', context: 'DB_PASSWORD' },
      { rule: 'watch-high-entropy', head: 'a8Kq', tail: 'Zp3m', length: 43, requests: 4, first: 17, last: 3 },
      { rule: 'build-ticket', head: 'Q7', tail: 'm2', length: 16, requests: 2, first: 9, last: 8, notReplaced: 'watch' },
      { rule: 'sk-prefixed-key', head: 'sk-t', tail: 'a91F', length: 40, requests: 7, first: 33, last: 5, notReplaced: 'allowed', detail: 'sk-test-[A-Za-z0-9]+', context: 'OPENAI_API_KEY' },
      { rule: 'private-key', head: '', tail: '', length: 1704, requests: 3, first: 12, last: 11 },
      { rule: 'jwt-any-boundary', head: 'eyJh', tail: 'Qssw', length: 212, requests: 8, first: 40, last: 27, exposed: 39, exposedIn: ['reasoning_content', 'thinking'] },
    ];
    return samples.map((sample, index) => {
      const id = placeholderID(index + 1);
      // The built-in watch rules never replace: their rows have no placeholder.
      const notReplaced = sample.notReplaced ?? (sample.rule.startsWith('watch-') ? 'watch' : '');
      return {
        id: `[[SECRET_${id}]]`,
        placeholder: notReplaced ? '' : `[[SECRET_${id.slice(0, 8)}]]`,
        not_replaced: notReplaced,
        detail: sample.detail ?? '',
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
        seen_minutes: seenMinutes(index, sample.first, sample.last),
      };
    });
  }

  // seenMinutes picks minutes between the first and the last time a sample
  // was seen, within the last hour, as the plugin keeps them.
  function seenMinutes(index, firstAgo, lastAgo) {
    const now = Math.floor(Date.now() / 60000);
    const minutes = [];
    for (let ago = Math.min(Math.floor(firstAgo), 60); ago >= Math.floor(lastAgo); ago -= 1) {
      const isEnd = ago === Math.floor(firstAgo) || ago === Math.floor(lastAgo);
      if (isEnd || noise(index * 1000 + ago) > 0.55) minutes.push((now - ago) * 60);
    }
    return minutes;
  }

  function recentList() {
    const enabled = Boolean(applied.effective?.show_recent_secrets);
    const items = [...recentItems].sort((left, right) => Number(right.exposed) - Number(left.exposed) || right.last_seen.localeCompare(left.last_seen));
    return { enabled, capacity: 100, idle_seconds: 3600, items: enabled ? items : [] };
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
    ['sk-prefixed-key', 412], ['url-credentials', 187], ['github-pat', 96], ['jwt-any-boundary', 58], ['aws-access-token', 31],
    ['private-key', 12], ['slack-webhook-url', 9], ['internal-token', 7], ['stripe-access-token', 4], ['gcp-api-key', 3],
    ['npm-access-token', 2], ['openai-api-key', 2], ['anthropic-api-key', 1], ['linear-api-key', 1],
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
    // The cache fills over the run, to the size that the status shows.
    const cacheBytes = Math.min(61250, 20000 + (minute - Math.ceil(STARTED_AT / 60000)) * 23) * 176;
    const rest = Math.max(0, memory - runtime - data - cacheBytes);
    const requests = rest * (large ? 0.8 : 0.35 + noise(minute + 31) * 0.3);
    const free = rest - requests;
    const bucket = { scanned, withSecrets, rules, blocked, memory, exposed, requests, cacheBytes, data, free, runtime };
    minuteCache.set(minute, bucket);
    return bucket;
  }

  const startMinute = Math.ceil(STARTED_AT / 60000);
  function completeMinutes() {
    const lastMinute = Math.floor(Date.now() / 60000) - 1;
    const minutes = [];
    for (let minute = startMinute; minute <= lastMinute; minute += 1) minutes.push(minute);
    return minutes;
  }

  // history keeps the last seconds of the minute history, as the plugin does
  // for the range query of the status.
  function history(seconds) {
    const minutes = completeMinutes().slice(-Math.min(HISTORY_MINUTES, Math.ceil(seconds / 60)));
    const buckets = minutes.map(minuteBucket);
    const ruleHits = {};
    buckets.forEach((bucket, offset) => {
      for (const [rule, count] of Object.entries(bucket.rules)) (ruleHits[rule] ??= []).push([offset, count]);
    });
    return {
      interval_seconds: 60,
      start: minutes[0] * 60,
      requests_scanned: buckets.map((bucket) => bucket.scanned),
      requests_with_secrets: buckets.map((bucket) => bucket.withSecrets),
      requests_exposed: buckets.map((bucket) => bucket.exposed),
      requests_blocked: buckets.map((bucket) => bucket.blocked),
      memory_bytes_max: buckets.map((bucket) => ['requests', 'cacheBytes', 'data', 'free', 'runtime'].reduce((total, key) => total + Math.round(bucket[key]), 0)),
      memory_requests_bytes: buckets.map((bucket) => Math.round(bucket.requests)),
      memory_cache_bytes: buckets.map((bucket) => Math.round(bucket.cacheBytes)),
      memory_data_bytes: buckets.map((bucket) => Math.round(bucket.data)),
      memory_free_bytes: buckets.map((bucket) => Math.round(bucket.free)),
      memory_runtime_bytes: buckets.map((bucket) => Math.round(bucket.runtime)),
      rule_hits: ruleHits,
    };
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
  const stops = [
    { started_at: iso(50.2 * HOUR + 6 * HOUR), stopped_at: iso(50.21 * HOUR), clean: true, requests_cut: 3, requests_cut_with_secrets: 1 },
    { started_at: iso(56.5 * HOUR + 50 * HOUR), stopped_at: iso(56.5 * HOUR), clean: false, requests_cut: 5, requests_cut_with_secrets: 2 },
    { started_at: iso(107 * HOUR + 2 * HOUR), stopped_at: iso(107 * HOUR), clean: true, requests_cut: 0, requests_cut_with_secrets: 0 },
  ];

  function status(historySeconds) {
    const sums = totals();
    const secretsReplaced = Object.values(sums.rules).reduce((total, count) => total + count, 0);
    cache.hits += Math.floor(Math.random() * 40);
    cache.misses += Math.floor(Math.random() * 6);
    cache.entries = Math.min(200000, cache.entries + Math.floor(Math.random() * 6));
    const effective = applied.effective;
    const disabled = new Set(effective?.disabled_rules ?? []);
    const extra = effective?.extra_rules ?? [];
    const listed = new Set();
    const rules = [];
    const add = (id, source) => {
      if (listed.has(id)) return;
      listed.add(id);
      rules.push({ id, source, disabled: disabled.has(id), hits: sums.rules[id] ?? 0 });
    };
    extra.forEach((rule) => add(rule.id, 'extra'));
    GITLEAKS_RULES.forEach((id) => add(id, id === 'private-key' ? 'builtin' : 'gitleaks'));
    BUILTIN_RULES.forEach((id) => add(id, 'builtin'));
    Object.keys(sums.rules).forEach((id) => add(id, 'removed'));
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
      rules,
      stops: { error: '', items: stops },
      recent_secrets: {
        enabled: Boolean(applied.effective?.show_recent_secrets),
        count: recentItems.length,
        exposed: recentItems.filter((item) => item.exposed).length,
        not_replaced: recentItems.filter((item) => item.not_replaced).length,
      },
    };
  }

  // The test endpoint, with a few patterns that stand for the plugin's rules.
  const SAMPLE_PATTERNS = [
    ['github-pat', /ghp_[A-Za-z0-9]{36}/g],
    ['aws-access-token', /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/g],
    ['sk-prefixed-key', /\bsk-[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]*/g],
    ['jwt-any-boundary', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ];

  function test(candidate, value) {
    const errors = validateConfig(candidate);
    if (errors.length) return { ok: false, errors, findings: [] };
    const disabled = new Set(candidate.disabled_rules ?? []);
    const found = new Map();
    for (const [rule, pattern] of SAMPLE_PATTERNS) {
      if (disabled.has(rule)) continue;
      for (const match of value.matchAll(pattern)) if (!found.has(match[0])) found.set(match[0], rule);
    }
    for (const rule of candidate.extra_rules ?? []) {
      for (const match of value.matchAll(goRegExp(rule.regex))) {
        const secret = match[rule.secret_group ?? 0];
        if (secret && !found.has(secret)) found.set(secret, rule.id);
      }
    }
    const minimum = candidate.min_length > 0 ? candidate.min_length : DEFAULTS.min_length;
    const findings = [...found].map(([match, rule]) => {
      const allow = (candidate.allow ?? []).find((pattern) => goRegExp(pattern, true).test(match));
      if (allow) return { rule, match, replaced: false, reason: 'allowed', allow };
      if (match.length < minimum) return { rule, match, replaced: false, reason: 'too_short' };
      return { rule, match, replaced: true, reason: 'replaced' };
    });
    // The watch: the built-in key name rule, and the watch rules.
    const watched = [...value.matchAll(WATCH_ASSIGNMENT)].map((match) => ['watch-assignment', match[1]]);
    for (const rule of candidate.watch_rules ?? []) {
      for (const match of value.matchAll(goRegExp(rule.regex))) watched.push([rule.id, match[rule.secret_group ?? 0]]);
    }
    for (const [rule, match] of watched) {
      if (match && !findings.some((finding) => finding.match === match)) findings.push({ rule, match, replaced: false, reason: 'watch' });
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
    const path = new URL(String(input), 'http://demo.invalid').pathname;
    const method = (options.method ?? 'GET').toUpperCase();
    const headers = new Headers(options.headers);
    const key = headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
    if (key === 'wrong') return json({ error: 'invalid management key' }, { status: 401 });
    if (path === '/v0/management/secretguard/status') {
      const range = new URL(String(input), 'http://demo.invalid').searchParams.get('range');
      return json(status(range === null ? HISTORY_MINUTES * 60 : Number(range)));
    }
    if (path === '/v0/management/secretguard/validate' && method === 'POST') {
      const errors = validateConfig(JSON.parse(options.body));
      return json({ ok: errors.length === 0, errors });
    }
    if (path === '/v0/management/secretguard/test' && method === 'POST') {
      const request = JSON.parse(options.body);
      return json(test(request.settings, request.value));
    }
    if (path === '/v0/management/secretguard/recent') return json(recentList());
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
