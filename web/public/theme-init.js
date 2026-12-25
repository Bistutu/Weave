try {
  var raw = localStorage.getItem('parallel.preferences');
  var prefs = raw ? JSON.parse(raw) : null;
  var theme = prefs && (prefs.theme === 'dark' || prefs.theme === 'light')
    ? prefs.theme
    : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var motion = reduced
    ? 'reduced'
    : (prefs && (prefs.motion === 'quiet' || prefs.motion === 'reduced' || prefs.motion === 'expressive')
      ? prefs.motion
      : (prefs && prefs.reduceMotion === true ? 'reduced' : 'expressive'));
  var root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.motion = motion;
  if (prefs && prefs.locale === 'en') root.lang = 'en';
} catch (e) {}
