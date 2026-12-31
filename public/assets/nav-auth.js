/**
 * Shared client-side RBAC & User Context helper for ChargeRoam dashboards.
 * - Fetches /api/auth/me
 * - Displays logged-in user badge & role in the sidebar footer
 * - Hides sidebar nav items not in user.allowedPages
 * - Injects the "User Management" link for Super Admin
 * - Exposes window.currentSimUser for quota badges on pages
 */
(function initDashboardThemeSync() {
  const STORAGE_KEY = "chargeroam_theme";
  const mql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

  if (!document.querySelector('link[href="/assets/dark-theme.css"]')) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/dark-theme.css";
    document.head.appendChild(link);
  }

  function getSavedPref() {
    try {
      const v = localStorage.getItem(STORAGE_KEY);
      if (v === "light" || v === "dark") return v;
    } catch (_) {}
    return "system";
  }

  function resolveEffective(pref) {
    if (pref === "light" || pref === "dark") return pref;
    return mql && mql.matches ? "light" : "dark";
  }

  function renderThemeButton(btn, effective) {
    if (!btn) return;
    const isLight = effective === "light";
    btn.title = isLight ? "Switch to Dark Mode" : "Switch to Light Mode";
    btn.innerHTML = isLight
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg><span>Dark</span>`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg><span>Light</span>`;
  }

  function applyTheme(pref) {
    const effective = resolveEffective(pref);
    document.documentElement.setAttribute("data-theme", effective);
    document.querySelectorAll("[data-dashboard-theme-toggle]").forEach((btn) => renderThemeButton(btn, effective));
    return effective;
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || resolveEffective(getSavedPref());
    const next = cur === "light" ? "dark" : "light";
    try { localStorage.setItem(STORAGE_KEY, next); } catch (_) {}
    applyTheme(next);
  }

  function ensureTopAccountBar() {
    const header = document.querySelector("header.top-header");
    if (!header) return null;
    let bar = header.querySelector("#topHeaderAccountBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "topHeaderAccountBar";
      bar.className = "top-header-account-bar";

      const themeBtn = document.createElement("button");
      themeBtn.type = "button";
      themeBtn.className = "top-theme-btn";
      themeBtn.setAttribute("data-dashboard-theme-toggle", "true");
      themeBtn.addEventListener("click", toggleTheme);
      renderThemeButton(themeBtn, applyTheme(getSavedPref()));
      bar.appendChild(themeBtn);

      const userPill = document.createElement("div");
      userPill.id = "topHeaderUserPill";
      userPill.className = "top-user-pill";
      userPill.innerHTML = `<span class="top-status-dot"></span><span class="top-user-name">…</span>`;
      bar.appendChild(userPill);

      const logoutBtn = document.createElement("button");
      logoutBtn.type = "button";
      logoutBtn.className = "top-logout-btn";
      logoutBtn.title = "Sign out";
      logoutBtn.innerHTML =
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>` +
        `<polyline points="16 17 21 12 16 7"></polyline>` +
        `<line x1="21" y1="12" x2="9" y2="12"></line></svg>` +
        `<span>Sign Out</span>`;
      logoutBtn.addEventListener("click", async () => {
        try {
          await fetch("/api/auth/logout", { method: "POST" });
        } catch (_) {}
        window.location.href = "/login";
      });
      bar.appendChild(logoutBtn);

      header.appendChild(bar);
    }
    return bar;
  }

  applyTheme(getSavedPref());
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureTopAccountBar);
  } else {
    ensureTopAccountBar();
  }

  if (mql) {
    const onSys = () => { if (getSavedPref() === "system") applyTheme("system"); };
    if (typeof mql.addEventListener === "function") mql.addEventListener("change", onSys);
    else if (typeof mql.addListener === "function") mql.addListener(onSys);
  }

  window.ChargeRoamTheme = {
    applyTheme,
    toggleTheme,
    ensureTopAccountBar,
    getEffectiveTheme: () => document.documentElement.getAttribute("data-theme") || resolveEffective(getSavedPref()),
  };
})();

(async function initChargeRoamNavAuth() {
  try {
    const res = await fetch("/api/auth/me");
    if (!res.ok) return;
    const data = await res.json();
    if (!data.authenticated || !data.user) return;

    const user = data.user;
    window.currentSimUser = user;
    document.dispatchEvent(new CustomEvent("sim-user-ready", { detail: user }));

    const sidebarNav = document.querySelector(".sidebar-nav");
    const sidebarFooter = document.querySelector(".sidebar-footer");

    // 1. Update top-right header account bar with logged-in user identity
    if (window.ChargeRoamTheme && typeof window.ChargeRoamTheme.ensureTopAccountBar === "function") {
      window.ChargeRoamTheme.ensureTopAccountBar();
    }
    const topUserPill = document.getElementById("topHeaderUserPill");
    if (topUserPill) {
      const roleBadge = user.isSuperAdmin
        ? `<span class="top-role-tag">SUPER ADMIN</span>`
        : `<span class="top-role-tag user-role-tag">@${escapeHtmlSimple(user.username)}</span>`;
      topUserPill.innerHTML =
        `<span class="top-status-dot"></span>` +
        `<span class="top-user-name">${escapeHtmlSimple(user.displayName || user.username)}</span>` +
        roleBadge;
    }

    // 1a. Inject Super Admin jump button to ChargeRoam CertLab in top-right bar
    const topBar = document.getElementById("topHeaderAccountBar");
    if (topBar && user.isSuperAdmin && !topBar.querySelector("#simJumpCertLabBtn")) {
      const jumpBtn = document.createElement("a");
      jumpBtn.id = "simJumpCertLabBtn";
      jumpBtn.href = "/certification/dashboard";
      jumpBtn.className = "top-theme-btn";
      jumpBtn.title = "Jump to ChargeRoam CertLab (Super Admin)";
      jumpBtn.style.textDecoration = "none";
      jumpBtn.style.borderColor = "#0d9488";
      jumpBtn.style.color = "#0d9488";
      jumpBtn.innerHTML = `<span>⇄</span><span>CertLab</span>`;
      topBar.insertBefore(jumpBtn, topBar.firstChild);
    }

    // 1b. Keep existing .sidebar-user updated in DOM for any legacy page script references
    if (sidebarFooter) {
      const existingUserBox = sidebarFooter.querySelector(".sidebar-user");
      if (existingUserBox) {
        const nameEl = existingUserBox.querySelector(".username");
        const roleEl = existingUserBox.querySelector(".user-role");
        if (nameEl) nameEl.textContent = user.displayName || user.username;
        if (roleEl) roleEl.textContent = user.isSuperAdmin ? "Super Admin" : `@${user.username} · User`;
      } else if (!document.getElementById("sidebarUserBadge")) {
        const badge = document.createElement("div");
        badge.id = "sidebarUserBadge";
        badge.style.cssText =
          "margin-bottom:10px;padding:8px 10px;border-radius:8px;background:#1e293b;border:1px solid #334155;font-size:12px;color:#e2e8f0;";
        const roleTag = user.isSuperAdmin
          ? '<span style="background:#2563eb;color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;">SUPER ADMIN</span>'
          : '<span style="background:#334155;color:#cbd5e1;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;">USER</span>';
        badge.innerHTML =
          `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:2px;">` +
          `<strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtmlSimple(user.displayName || user.username)}</strong>${roleTag}` +
          `</div>` +
          `<div style="font-size:11px;color:#94a3b8;font-family:monospace;">@${escapeHtmlSimple(user.username)}</div>`;
        sidebarFooter.insertBefore(badge, sidebarFooter.firstChild);
      }
    }

    // 2. Inject JSON Validator link for users with validator permission (or Super Admin)
    const canSeeValidator = user.isSuperAdmin || (Array.isArray(user.allowedPages) && user.allowedPages.includes("validator"));
    if (sidebarNav && canSeeValidator && !sidebarNav.querySelector('a[href="/validator"]')) {
      const valLink = document.createElement("a");
      valLink.href = "/validator";
      valLink.className = "nav-item" + (window.location.pathname === "/validator" || window.location.pathname === "/validator.html" ? " active" : "");
      valLink.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M9 11l3 3L22 4"></path>` +
        `<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>` +
        `<span>JSON Validator</span>`;
      const logsNav = sidebarNav.querySelector('a[href="/logs"]') || sidebarNav.querySelector('a[href="/logs.html"]');
      if (logsNav && logsNav.parentNode) {
        logsNav.insertAdjacentElement("afterend", valLink);
      } else {
        sidebarNav.appendChild(valLink);
      }
    }

    // 2a. Inject Bug Tracker link for all authenticated users (if not already present)
    if (sidebarNav && !sidebarNav.querySelector('a[href="/bugs"]')) {
      const bugGrp = document.createElement("div");
      bugGrp.className = "nav-group-title";
      bugGrp.textContent = "SUPPORT";
      const bugLink = document.createElement("a");
      bugLink.href = "/bugs";
      bugLink.className = "nav-item" + (window.location.pathname === "/bugs" || window.location.pathname === "/bugs.html" ? " active" : "");
      bugLink.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M8 2l1.88 1.88"></path><path d="M14.12 3.88L16 2"></path>` +
        `<path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"></path>` +
        `<path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"></path>` +
        `<path d="M12 20v-9"></path><path d="M6.53 9C4.6 8.8 3 7.1 3 5"></path>` +
        `<path d="M6 13H2"></path><path d="M3 21c0-2.1 1.7-3.9 3.8-4"></path>` +
        `<path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"></path><path d="M22 13h-4"></path>` +
        `<path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"></path></svg>` +
        `<span>Bug Reports</span>`;
      sidebarNav.appendChild(bugGrp);
      sidebarNav.appendChild(bugLink);
    }

    // 2b. Inject User Management & User Activity nav items for Super Admin if not already present
    if (sidebarNav && user.isSuperAdmin && !sidebarNav.querySelector('a[href="/users"]')) {
      const grp = document.createElement("div");
      grp.className = "nav-group-title";
      grp.textContent = "ADMINISTRATION";
      const link = document.createElement("a");
      link.href = "/users";
      link.className = "nav-item" + (window.location.pathname === "/users" ? " active" : "");
      link.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle>` +
        `<path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>` +
        `User Management`;
      sidebarNav.appendChild(grp);
      sidebarNav.appendChild(link);
    }

    if (sidebarNav && user.isSuperAdmin && !sidebarNav.querySelector('a[href="/assignments"]')) {
      const assignLink = document.createElement("a");
      assignLink.href = "/assignments";
      assignLink.className = "nav-item" + (window.location.pathname === "/assignments" || window.location.pathname === "/assignments.html" ? " active" : "");
      assignLink.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path>` +
        `<rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect>` +
        `<path d="M9 14l2 2 4-4"></path></svg>` +
        `<span>User Assignments</span>`;
      const usersNav = sidebarNav.querySelector('a[href="/users"]');
      if (usersNav && usersNav.parentNode) {
        usersNav.insertAdjacentElement("afterend", assignLink);
      } else {
        sidebarNav.appendChild(assignLink);
      }
    }

    if (sidebarNav && user.isSuperAdmin && !sidebarNav.querySelector('a[href="/activity"]')) {
      const actLink = document.createElement("a");
      actLink.href = "/activity";
      actLink.className = "nav-item" + (window.location.pathname === "/activity" || window.location.pathname === "/activity.html" ? " active" : "");
      actLink.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>` +
        `<span>User Activity</span>`;
      const anchorNav = sidebarNav.querySelector('a[href="/assignments"]') || sidebarNav.querySelector('a[href="/users"]');
      if (anchorNav && anchorNav.parentNode) {
        anchorNav.insertAdjacentElement("afterend", actLink);
      } else {
        sidebarNav.appendChild(actLink);
      }
    }

    if (sidebarNav && user.isSuperAdmin && !sidebarNav.querySelector('a[href="/retention"]')) {
      const retLink = document.createElement("a");
      retLink.href = "/retention";
      retLink.className = "nav-item" + (window.location.pathname === "/retention" || window.location.pathname === "/retention.html" ? " active" : "");
      retLink.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<polyline points="3 6 5 6 21 6"></polyline>` +
        `<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>` +
        `<path d="M10 11v6"></path><path d="M14 11v6"></path>` +
        `<path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>` +
        `<span>Data Retention</span>`;
      const actAnchor = sidebarNav.querySelector('a[href="/activity"]') || sidebarNav.querySelector('a[href="/assignments"]') || sidebarNav.querySelector('a[href="/users"]');
      if (actAnchor && actAnchor.parentNode) {
        actAnchor.insertAdjacentElement("afterend", retLink);
      } else {
        sidebarNav.appendChild(retLink);
      }
    }

    if (sidebarNav && user.isSuperAdmin && !sidebarNav.querySelector('a[href="/certification/dashboard"]')) {
      const certLink = document.createElement("a");
      certLink.href = "/certification/dashboard";
      certLink.className = "nav-item";
      certLink.title = "Jump to ChargeRoam CertLab (Super Admin)";
      certLink.innerHTML =
        `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>` +
        `<polyline points="9 12 11 14 15 10"></polyline></svg>` +
        `<span>ChargeRoam CertLab</span>`;
      const retAnchor = sidebarNav.querySelector('a[href="/retention"]') || sidebarNav.querySelector('a[href="/activity"]') || sidebarNav.querySelector('a[href="/users"]');
      if (retAnchor && retAnchor.parentNode) {
        retAnchor.insertAdjacentElement("afterend", certLink);
      } else {
        sidebarNav.appendChild(certLink);
      }
    }

    // 3. Hide restricted sidebar links for normal users
    if (sidebarNav && !user.isSuperAdmin) {
      const allowed = new Set(user.allowedPages || []);
      const hrefToPage = {
        "/": "handshakes",
        "/index.html": "handshakes",
        "/cpo": "cpo",
        "/cpo.html": "cpo",
        "/cpo-locations": "cpo-locations",
        "/cpo-locations.html": "cpo-locations",
        "/location-builder": "cpo-locations",
        "/emsp": "emsp",
        "/emsp.html": "emsp",
        "/logs": "logs",
        "/logs.html": "logs",
        "/validator": "validator",
        "/validator.html": "validator",
        "/docs": "docs",
        "/api-docs": "docs",
      };
      sidebarNav.querySelectorAll("a.nav-item").forEach((a) => {
        const href = a.getAttribute("href");
        const pageKey = hrefToPage[href];
        if (pageKey && !allowed.has(pageKey)) {
          a.style.display = "none";
        }
      });
      sidebarNav.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
        el.style.display = "none";
      });
    }

    // 4. Hide Super Admin-only Danger Zone if not Super Admin (or relabel for user)
    if (!user.isSuperAdmin) {
      const clearBtn = document.querySelector('button[onclick="openClearAllModal()"]');
      if (clearBtn) {
        const dangerSection = clearBtn.closest("section");
        if (dangerSection) dangerSection.style.display = "none";
      }
    }
  } catch (err) {
    console.warn("[nav-auth] init warning:", err.message);
  }

  function escapeHtmlSimple(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
})();
