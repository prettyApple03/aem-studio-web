(() => {
  const [navigation] = performance.getEntriesByType('navigation');
  if (navigation?.type !== 'reload') return;

  const home = new URL('./', window.location.href);
  if (home.href !== window.location.href) window.location.replace(home.href);
})();
