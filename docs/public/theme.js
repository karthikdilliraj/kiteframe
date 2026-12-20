(() => {
  const root = document.documentElement;
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const storageKey = 'kiteframe-docs-theme';
  let preference;

  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'light' || saved === 'dark') preference = saved;
  } catch {
    // Theme switching still works when local storage is unavailable.
  }

  const currentTheme = () => preference ?? (systemTheme.matches ? 'dark' : 'light');
  root.dataset.theme = currentTheme();

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.querySelector('.theme-toggle');

    const updateTheme = () => {
      const theme = currentTheme();
      root.dataset.theme = theme;
      toggle.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    };

    updateTheme();
    toggle.hidden = false;
    systemTheme.addEventListener('change', updateTheme);

    toggle.addEventListener('click', () => {
      preference = currentTheme() === 'dark' ? 'light' : 'dark';
      updateTheme();
      try {
        localStorage.setItem(storageKey, preference);
      } catch {
        // Keep the selected theme for this page.
      }
    });
  });
})();
