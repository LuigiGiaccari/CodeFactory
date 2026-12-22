(() => {
  const api = window.codefactory || window.fileReview || window.crashReview;
  api.observeTheme(theme => {
    document.documentElement.dataset.theme = theme;
    const control = document.getElementById("theme");
    if (control) control.elements.namedItem("theme").value = theme;
  });
})();
