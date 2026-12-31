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

  previewReportPdf(reportId, label = "") {
    if (!reportId) return;
    const basePdf = `/api/certification/reports/${encodeURIComponent(reportId)}/export/pdf`;
    const buildPreviewUrl = () => `${basePdf}?inline=1&t=${Date.now()}`;

    let backdrop = document.getElementById("certPdfPreviewBackdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "certPdfPreviewBackdrop";
      backdrop.className = "modal-backdrop";
      backdrop.innerHTML = `
        <div class="modal" style="width:min(1180px,96vw);max-width:96vw;height:90vh;max-height:92vh;display:flex;flex-direction:column;padding:14px 16px;gap:10px">
          <div class="modal-header" style="margin-bottom:0;flex-wrap:wrap;gap:8px">
            <div style="min-width:0">
              <h3 id="certPdfPreviewTitle" style="font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">PDF Preview</h3>
              <div id="certPdfPreviewMeta" class="muted" style="font-size:11px">In-browser preview — refresh to reload the latest rendered PDF or download a copy.</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn btn-secondary btn-sm" id="certPdfRefreshBtn">↻ Refresh</button>
              <a class="btn btn-secondary btn-sm" id="certPdfNewTabBtn" target="_blank" rel="noopener">↗ Open in Tab</a>
              <a class="btn btn-primary btn-sm" id="certPdfDownloadBtn">↓ Download PDF</a>
              <button type="button" class="btn btn-secondary btn-sm" id="certPdfCloseBtn" title="Close (Esc)">✕</button>
            </div>
          </div>
          <div style="position:relative;flex:1;min-height:0;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface-alt)">
            <div id="certPdfLoading" class="muted" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;pointer-events:none;background:var(--surface-alt)">Loading PDF preview…</div>
            <iframe id="certPdfFrame" title="Certification Report PDF Preview" style="position:relative;z-index:1;width:100%;height:100%;border:none;background:#ffffff"></iframe>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      const closeModal = () => {
        backdrop.classList.remove("open");
        const frame = document.getElementById("certPdfFrame");
        if (frame) frame.src = "about:blank";
      };
      document.getElementById("certPdfCloseBtn").addEventListener("click", closeModal);
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal();
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && backdrop.classList.contains("open")) closeModal();
      });
    }

    const titleEl = document.getElementById("certPdfPreviewTitle");
    const metaEl = document.getElementById("certPdfPreviewMeta");
    const frameEl = document.getElementById("certPdfFrame");
    const loadEl = document.getElementById("certPdfLoading");
    const newTabEl = document.getElementById("certPdfNewTabBtn");
    const dlEl = document.getElementById("certPdfDownloadBtn");
    const refreshBtn = document.getElementById("certPdfRefreshBtn");

    const loadPreview = (isRefresh = false) => {
      const url = buildPreviewUrl();
      if (loadEl) loadEl.style.display = "flex";
      if (newTabEl) newTabEl.href = url;
      if (dlEl) dlEl.href = `${basePdf}?t=${Date.now()}`;
      if (frameEl) {
        frameEl.onload = () => {
          if (loadEl) loadEl.style.display = "none";
        };
        frameEl.src = url;
      }
      if (metaEl) {
        metaEl.textContent = `${isRefresh ? "Refreshed" : "Loaded"} at ${new Date().toLocaleTimeString()} · Use Refresh after workflow updates or Download PDF to save.`;
      }
      if (isRefresh) this.toast("PDF preview refreshed", "success");
    };

    titleEl.textContent = `PDF Preview · ${label || reportId}`;
    refreshBtn.onclick = () => loadPreview(true);
    backdrop.classList.add("open");
    loadPreview(false);
  },
};
