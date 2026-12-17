// The preference belongs to the device. Absence means follow the system.
(() => {
  const key = 'vocab:theme';
  const media = matchMedia('(prefers-color-scheme: dark)');
  function apply() {
    let choice;
    try { choice = localStorage.getItem(key); } catch {}
    const root = document.documentElement;
    root.dataset.theme = choice === 'dark' || choice === 'light' ? choice : (media.matches ? 'dark' : 'light');
    const dark = root.dataset.theme === 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#102023' : '#fbfaf6');
    document.querySelectorAll('[data-theme-switch]').forEach(button => {
      button.title = dark ? '切換淺色模式' : '切換深色模式';
      button.setAttribute('aria-label', button.title);
    });
    const picker = document.getElementById('appearance');
    if (picker) picker.value = choice || 'system';
  }
  function set(value) {
    try {
      if (value === 'system') localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { document.documentElement.dataset.theme = value; return; }
    apply();
  }
  apply();
  media.addEventListener('change', apply);
  addEventListener('storage', e => { if (e.key === key) apply(); });
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.querySelectorAll('[data-theme-switch]').forEach(b => {
      b.addEventListener('click', () => set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
    });
    document.getElementById('appearance')?.addEventListener('change', e => set(e.target.value));
  });
})();
