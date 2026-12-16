// The page follows the theme of the management center that shows it in an
// iframe. The management center sets data-theme on its root: "dark", "white",
// or nothing for light. When the parent is on another origin, or there is no
// parent, the page follows the system color scheme.

const THEMES = new Set(['light', 'white', 'dark']);

export function startTheme(onChange) {
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const parentRoot = sameOriginParentRoot();

  const resolve = () => {
    if (parentRoot) {
      const theme = parentRoot.getAttribute('data-theme') || 'light';
      return THEMES.has(theme) ? theme : 'light';
    }
    return media.matches ? 'dark' : 'light';
  };

  const apply = () => {
    const theme = resolve();
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    onChange?.(theme);
  };

  apply();
  if (parentRoot) {
    new MutationObserver(apply).observe(parentRoot, { attributes: true, attributeFilter: ['data-theme'] });
  } else {
    media.addEventListener('change', apply);
  }
}

function sameOriginParentRoot() {
  if (window.parent === window) return null;
  try {
    return window.parent.document.documentElement;
  } catch {
    return null;
  }
}
