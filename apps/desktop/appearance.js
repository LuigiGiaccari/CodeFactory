let theme = window.codefactory.initialTheme;
document.documentElement.dataset.theme = theme;
document.addEventListener("DOMContentLoaded", () => {
  const control = document.getElementById("theme");
  control.value = theme;
  control.addEventListener("change", async () => {
    control.disabled = true;
    try {
      await window.codefactory.setTheme(control.value);
      theme = control.value;
      document.documentElement.dataset.theme = theme;
    } catch {
      control.value = theme;
      document.getElementById("status").textContent = "Could not save your theme preference.";
    } finally {
      control.disabled = false;
    }
  });
});
