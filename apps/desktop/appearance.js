const scheme = window.matchMedia("(prefers-color-scheme: light)");
const label = document.createElement("label");
label.id = "theme-label";
label.append("Theme");
const control = document.createElement("select");
control.id = "theme";
control.add(new Option("Dark", "dark"));
control.add(new Option("Light", "light"));
control.value = scheme.matches ? "light" : "dark";
label.append(control);
document.querySelector("header").append(label);
scheme.addEventListener("change", () => { control.value = scheme.matches ? "light" : "dark"; });
control.addEventListener("change", async () => {
  control.disabled = true;
  try { await window.codefactory.setTheme(control.value); }
  catch {
    control.value = scheme.matches ? "light" : "dark";
    document.querySelector("#status").textContent = "Could not save your theme preference.";
  } finally { control.disabled = false; }
});
