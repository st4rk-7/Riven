// The app and price pages follow the system's light or dark setting; the landing page keeps its own look.
if (window.location.pathname !== "/") {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => document.documentElement.classList.toggle("dark", dark.matches);
  apply();
  dark.addEventListener("change", apply);
}


const params = new URLSearchParams(window.location.search);

if (params.get("view") === "observation-demo") {
  // Preserve the existing RIV-3 page and its real API request.
  void import("./main");
} else if (window.location.pathname === "/prices" || window.location.pathname.startsWith("/prices/")) {
  // Public price search: lowest checked prices on Amazon and eBay, no sign-in.
  void import("./prices/main");
} else if (window.location.pathname === "/") {
  // RIV-27: public landing page; its Sign in links go to /app.
  void import("./landing/main");
} else {
  // Start the new RIV-16 interface.
  void import("./riven-main");
}
