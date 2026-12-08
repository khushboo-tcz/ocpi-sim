/**
 * Shared client-side RBAC & User Context helper for ChargeRoam dashboards.
 * - Fetches /api/auth/me
 * - Displays logged-in user badge & role in the sidebar footer
 * - Hides sidebar nav items not in user.allowedPages
 * - Injects the "User Management" link for Super Admin
 * - Exposes window.currentSimUser for quota badges on pages
 */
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

    // 1. Update existing .sidebar-user or add a clean user badge above Sign Out button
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

    // 2. Inject User Management nav item for Super Admin if not already present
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
