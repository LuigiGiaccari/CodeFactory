(() => {
  const light = window.matchMedia("(prefers-color-scheme: light)");
  function applyTheme() {
    const theme = light.matches ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    const control = document.getElementById("theme");
    if (control) control.value = theme;
  }
  light.addEventListener("change",applyTheme);
  applyTheme();
})();
