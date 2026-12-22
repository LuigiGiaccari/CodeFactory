(() => {
  const api = window.codefactory || window.fileReview || window.crashReview;
  api.observeTheme(theme => {
    document.documentElement.dataset.theme = theme;
    document.dispatchEvent(new Event("desktop-theme-changed"));
  });
})();
