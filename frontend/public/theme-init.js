try {
  document.documentElement.dataset.theme =
    localStorage.getItem("santa.theme") === "light" ? "light" : "dark";
} catch {
  document.documentElement.dataset.theme = "dark";
}
