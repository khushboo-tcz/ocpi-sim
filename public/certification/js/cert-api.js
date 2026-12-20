window.CertTheme = (function () {
  const STORAGE_KEY = "chargeroam_theme";
  const LEGACY_KEY = "cert_theme";
  const mql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

  const MOON_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
  const SUN_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`;

  function getSavedPreference() {
    try {
      const v = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_KEY);
      if (v === "light" || v === "dark") return v;
    } catch (_) {}
    return "system";
  }

  function resolve(pref) {
    if (pref === "light" || pref === "dark") return pref;
    return mql && mql.matches ? "light" : "dark";
  }

  function getEffective() {
    return document.documentElement.getAttribute("data-theme") || resolve(getSavedPreference());
  }

  function syncButtons(effective) {
    const isLight = effective === "light";
    document.querySelectorAll("[data-cert-theme-toggle]").forEach((btn) => {
      btn.setAttribute("aria-label", isLight ? "Switch to dark theme" : "Switch to light theme");
      btn.setAttribute("title", isLight ? "Switch to Dark Mode" : "Switch to Light Mode");
      btn.innerHTML = isLight
        ? `${MOON_ICON}<span>Dark</span>`
        : `${SUN_ICON}<span>Light</span>`;
    });
  }

  function apply(pref) {
    const effective = resolve(pref);
    document.documentElement.setAttribute("data-theme", effective);
    syncButtons(effective);
    return effective;
  }

  function toggle() {
    const next = getEffective() === "light" ? "dark" : "light";
    try {
      localStorage.setItem(STORAGE_KEY, next);
      localStorage.setItem(LEGACY_KEY, next);
    } catch (_) {}
    return apply(next);
  }

  function bindButtons() {
    syncButtons(getEffective());
    document.querySelectorAll("[data-cert-theme-toggle]").forEach((btn) => {
      if (btn.dataset.themeBound === "1") return;
      btn.dataset.themeBound = "1";
      btn.addEventListener("click", toggle);
    });
  }

  // Apply immediately to avoid flash of wrong theme
  apply(getSavedPreference());

  if (mql) {
    const onSysChange = () => {
      if (getSavedPreference() === "system") apply("system");
    };
    if (typeof mql.addEventListener === "function") mql.addEventListener("change", onSysChange);
    else if (typeof mql.addListener === "function") mql.addListener(onSysChange);
  }

  // Keep synced across open browser tabs
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY && (e.newValue === "light" || e.newValue === "dark")) {
      apply(e.newValue);
    }
  });

  document.addEventListener("DOMContentLoaded", bindButtons);

  return { apply, toggle, bindButtons, getEffective, syncButtons };
})();

window.CertAPI = {
  user: null,

  esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  },

  async request(path, opts = {}) {
    const res = await fetch(`/api/certification${path}`, {
      headers: {
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
      ...opts,
    });
    if (res.status === 401 && !path.startsWith("/auth/")) {
      window.location.href = `/certification/login?returnUrl=${encodeURIComponent(window.location.pathname + window.location.search)}`;
      throw new Error("Session expired");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  },

  hasPerm(perm) {
    if (!this.user) return false;
    if (this.user.role === "SUPER_ADMIN") return true;
    return Array.isArray(this.user.permissions) && this.user.permissions.includes(perm);
  },

  badge(value) {
    const v = String(value || "NOT_EXECUTED").toUpperCase();
    const cls = `b-${v.toLowerCase()}`;
    return `<span class="badge ${cls}">${this.esc(v.replace(/_/g, " "))}</span>`;
  },

  fmtDate(d) {
    if (!d) return "—";
    try {
      return new Date(d).toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(d);
    }
  },

  toast(msg, kind = "info") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  },
};
