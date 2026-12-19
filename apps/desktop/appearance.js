let theme = window.codefactory.initialTheme;
document.documentElement.dataset.theme = theme;
document.addEventListener("DOMContentLoaded", () => {
const label = document.createElement("label");
label.id = "theme-label";
label.append("Theme");
const control = document.createElement("select");
control.id = "theme";
control.add(new Option("Dark", "dark"));
control.add(new Option("Light", "light"));
control.value = theme;
label.append(control);
document.querySelector("header").append(label);
control.addEventListener("change", async () => {
  control.disabled = true;
  try {
    await window.codefactory.setTheme(control.value);
    theme=control.value;
    document.documentElement.dataset.theme=theme;
  }
  catch {
    control.value = theme;
    document.querySelector("#status").textContent = "Could not save your theme preference.";
  } finally { control.disabled = false; }
});
});
