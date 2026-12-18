/**
 * Shared ChargeRoam Theme Manager
 * - Defaults to user's browser/OS preference (prefers-color-scheme)
 * - Allows manual Light / Dark toggle persisted in localStorage
 * - Reacts live if the user changes their OS/browser theme
 */
(function initChargeRoamTheme() {
  const STORAGE_KEY = "chargeroam_theme";
  const mql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

  function getSavedPreference() {
    try {
      const v = localStorage.getItem(STORAGE_KEY);
      if (v === "light" || v === "dark") return v;
    } catch (_) {}
    return "system";
  }

  function resolveEffectiveTheme(pref) {
    if (pref === "light" || pref === "dark") return pref;
    return mql && mql.matches ? "light" : "dark";
  }

  function updateToggleButtons(effective) {
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      const isLight = effective === "light";
      btn.setAttribute("aria-label", isLight ? "Switch to dark theme" : "Switch to light theme");
      btn.setAttribute("title", isLight ? "Switch to Dark Mode" : "Switch to Light Mode");
      btn.innerHTML = isLight
        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg><span>Dark</span>`
        : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg><span>Light</span>`;
    });
  }

  function applyTheme(pref) {
    const effective = resolveEffectiveTheme(pref);
    document.documentElement.setAttribute("data-theme", effective);
    updateToggleButtons(effective);
    return effective;
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || resolveEffectiveTheme(getSavedPreference());
    const next = current === "light" ? "dark" : "light";
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (_) {}
    applyTheme(next);
  }

  // Apply immediately to avoid flash of wrong theme
  applyTheme(getSavedPreference());

  if (mql) {
    const onSystemChange = () => {
      if (getSavedPreference() === "system") {
        applyTheme("system");
      }
    };
    if (typeof mql.addEventListener === "function") mql.addEventListener("change", onSystemChange);
    else if (typeof mql.addListener === "function") mql.addListener(onSystemChange);
  }

  document.addEventListener("DOMContentLoaded", () => {
    const effective = applyTheme(getSavedPreference());
    updateToggleButtons(effective);
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      btn.addEventListener("click", toggleTheme);
    });
  });

  window.ChargeRoamTheme = {
    applyTheme,
    toggleTheme,
    getEffectiveTheme: () => document.documentElement.getAttribute("data-theme") || resolveEffectiveTheme(getSavedPreference()),
  };
})();
