// The plugin ID in the CLIProxyAPI plugin store.
export const PLUGIN_ID = 'secretguard';

// availableUpdate returns the version that the plugin store offers for this
// plugin, or null. CLIProxyAPI sets update_available only for the source that
// installed the plugin. More than one such entry is ambiguous, so the page
// shows no update, as the management center does.
export function availableUpdate(store) {
  const plugins = Array.isArray(store?.plugins) ? store.plugins : [];
  const updates = plugins.filter((entry) => entry?.id === PLUGIN_ID && entry.installed === true && entry.update_available === true);
  if (updates.length !== 1) return null;
  const { version } = updates[0];
  // CLIProxyAPI drops the v of a release tag. The header adds its own.
  const number = typeof version === 'string' ? version.trim().replace(/^v/i, '') : '';
  return number || null;
}
