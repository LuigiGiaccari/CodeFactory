(() => {
  const api = window.codefactory || window.fileReview || window.crashReview;
  api.observeTheme((theme,preference=theme) => {
    document.documentElement.dataset.themePreference = preference;
    document.documentElement.dataset.theme = theme;
    document.dispatchEvent(new Event("desktop-theme-changed"));
  });
})();
