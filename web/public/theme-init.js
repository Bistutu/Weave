try {
  var raw = localStorage.getItem('parallel.preferences');
  var prefs = raw ? JSON.parse(raw) : null;
  var theme = prefs && (prefs.theme === 'dark' || prefs.theme === 'light')
    ? prefs.theme
    : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  var root = document.documentElement;
  root.dataset.theme = theme;
  if (prefs && prefs.locale === 'en') root.lang = 'en';
} catch (e) {}
