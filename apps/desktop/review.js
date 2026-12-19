document.documentElement.dataset.theme = window.fileReview.initialTheme;
window.fileReview.receive((change) => {
  document.getElementById("filename").textContent = change.path;
  document.querySelector("pre").textContent = change.content;
});
