const PAGE_SUFFIX = '/v0/resource/plugins/secretguard/dashboard';
// A reverse proxy can put CLIProxyAPI under a path prefix. The page keeps it.
const API_PREFIX = location.pathname.endsWith(PAGE_SUFFIX) ? location.pathname.slice(0, -PAGE_SUFFIX.length) : '';

export const PATHS = {
  status: '/v0/management/secretguard/status',
  validate: '/v0/management/secretguard/validate',
  test: '/v0/management/secretguard/test',
  recent: '/v0/management/secretguard/recent',
  forget: '/v0/management/secretguard/recent/forget',
  dismiss: '/v0/management/secretguard/recent/dismiss',
  bundled: '/v0/management/secretguard/rulesets/bundled',
  webhookTest: '/v0/management/secretguard/webhooks/test',
  pluginConfig: '/v8/management/config/plugins/configs/secretguard',
  pluginsConfig: '/v8/management/config/plugins',
  shutdownTimeout: '/v8/management/config/server/shutdown-timeout',
};

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// createClient sends authenticated management API requests. When CLIProxyAPI
// rejects the key, it asks for a new one and sends the same request again.
export function createClient(keys) {
  async function request(path, options = {}) {
    let key = await keys.current();
    for (;;) {
      const headers = new Headers(options.headers);
      headers.set('Authorization', `Bearer ${key}`);
      let response;
      try {
        response = await fetch(API_PREFIX + path, { ...options, headers, cache: 'no-store', credentials: 'omit' });
      } catch {
        throw new ApiError(0, 'The page cannot reach CLIProxyAPI.');
      }
      if (response.status === 401) {
        key = await keys.replace('CLIProxyAPI did not accept this management key.');
        continue;
      }
      if (response.ok) return response;
      throw new ApiError(response.status, await errorMessage(response));
    }
  }

  async function json(path, options) {
    const response = await request(path, options);
    return response.json();
  }

  return {
    request,
    // status takes the seconds of minute history that the page shows, so a
    // refresh every few seconds sends no more than the page needs.
    status: (historySeconds) => json(`${PATHS.status}?range=${historySeconds}`),
    // validate returns { ok, errors: [{ field, message }] }.
    async validate(settings) {
      return json(PATHS.validate, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
    },
    // test returns { ok, errors, findings: [{ rule, match, replaced, reason, allow }] }.
    async test(settings, value) {
      return json(PATHS.test, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings, value }),
      });
    },
    // recent returns { enabled, since, limits, dropped, items }. The items hold
    // the first and last characters of secrets: load them only when a person
    // asks to see them. With a window { from, to } in Unix seconds, each item
    // tells in in_window whether a request held it then.
    recent: (window) => json(window ? `${PATHS.recent}?from=${window.from}&to=${window.to}` : PATHS.recent),
    // forgetRecent takes { id } or { all: true } and returns the new list.
    async forgetRecent(target) {
      return json(PATHS.forget, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target),
      });
    },
    // dismissRecent marks a value that was not replaced as not secret, and
    // returns the new list.
    async dismissRecent(id) {
      return json(PATHS.dismiss, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    },
    // testWebhook sends a test message to { url, format } and returns
    // { ok, errors: [{ field, message }], error }.
    async testWebhook(webhook) {
      return json(PATHS.webhookTest, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhook),
      });
    },
    // bundledRuleset returns the TOML of a ruleset that comes with the plugin.
    async bundledRuleset(name) {
      const response = await request(`${PATHS.bundled}?${new URLSearchParams({ name })}`);
      return response.text();
    },
    async shutdownTimeout() {
      try {
        const value = await json(PATHS.shutdownTimeout);
        return typeof value === 'number' ? value : 0;
      } catch (error) {
        // The key is not in config.yaml: CLIProxyAPI uses 0.
        if (error.status === 404) return 0;
        throw error;
      }
    },
    // pluginConfig returns the plugin object in config.yaml and the version of
    // the file. Every ETag of CLIProxyAPI is the hash of the whole file, so a
    // plugin without an object yet takes the version from its parent.
    async pluginConfig() {
      let value = {};
      let response;
      try {
        response = await request(PATHS.pluginConfig);
        const decoded = await response.json();
        if (decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded)) value = decoded;
      } catch (error) {
        if (error.status !== 404) throw error;
        response = await request(PATHS.pluginsConfig);
      }
      const etag = response.headers.get('ETag');
      if (!etag) {
        throw new ApiError(0, 'CLIProxyAPI sent no version of config.yaml, so the page cannot save without a risk to overwrite other changes.');
      }
      return { value, etag };
    },
    async savePluginConfig(value, etag) {
      return request(PATHS.pluginConfig, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': etag },
        body: JSON.stringify(value),
      });
    },
  };
}

async function errorMessage(response) {
  const text = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message ?? parsed?.message ?? parsed?.error;
    // CLIProxyAPI often answers with a code such as read_failed.
    if (typeof message === 'string' && /^[a-z0-9_]+$/.test(message)) {
      return `CLIProxyAPI answered with HTTP ${response.status} (${message}).`;
    }
    if (typeof message === 'string' && message) return message;
  } catch {
    // The body is not JSON.
  }
  if (response.status === 403) {
    return 'CLIProxyAPI does not allow management from this address. Open the page from localhost, or set remote-management.allow-remote.';
  }
  if (response.status === 404) return 'The management API is off, or this plugin did not register its routes.';
  return text.trim() || `CLIProxyAPI answered with HTTP ${response.status}.`;
}
