try {
  const forced = new URLSearchParams(location.search).get("theme");
  if (forced === "light" || forced === "dark") localStorage.setItem("byeolmuri-ops.theme", forced);
  const saved = forced === "light" || forced === "dark" ? forced : localStorage.getItem("byeolmuri-ops.theme");
  const theme = saved === "light" || saved === "dark" ? saved
    : matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#ffffff" : "#1d1d20";
} catch {
  document.documentElement.dataset.theme = "dark";
}
