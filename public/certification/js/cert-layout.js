window.initCertLayout = async function ({ active = "dashboard", title = "Certification Dashboard", subtitle = "" } = {}) {
  const me = await window.CertAPI.request("/auth/me");
  if (!me.authenticated) {
    window.location.href = `/certification/login?returnUrl=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    return null;
  }
  window.CertAPI.user = me.user;

  const navItems = [
    { group: "Overview", items: [
      { key: "dashboard", label: "Dashboard", href: "/certification/dashboard", icon: "◈" },
      { key: "projects", label: "Certification Projects", href: "/certification/projects", icon: "▣" },
      { key: "new", label: "Create New Certification", href: "/certification/projects?new=1", icon: "＋", perm: "projects:create" },
    ]},
    { group: "Compliance Testing", items: [
      { key: "catalogue", label: "Test Case Catalogue", href: "/certification/catalogue", icon: "☰" },
      { key: "execute", label: "Test Execution", href: "/certification/execute", icon: "▶", perm: "tests:execute" },
      { key: "history", label: "Execution History", href: "/certification/history", icon: "◷" },
      { key: "issues", label: "Issue Management", href: "/certification/issues", icon: "⚠" },
      { key: "reports", label: "Certification Reports", href: "/certification/reports", icon: "▤" },
    ]},
    { group: "Administration", items: [
      { key: "users", label: "User Management", href: "/certification/users", icon: "◎", perm: "users:manage" },
      { key: "config", label: "Configuration", href: "/certification/config", icon: "⚙", perm: "config:manage" },
      { key: "audit", label: "Audit Logs", href: "/certification/audit-logs", icon: "≡", perm: "audit:view" },
    ]},
  ];

  const navHtml = navItems
    .map((sec) => {
      const visible = sec.items.filter((i) => !i.perm || window.CertAPI.hasPerm(i.perm));
      if (!visible.length) return "";
      return `
        <div class="cert-nav-label">${sec.group}</div>
        ${visible
          .map(
            (i) =>
              `<a href="${i.href}" title="${i.label}" class="${active === i.key ? "active" : ""}"><span class="nav-icon">${i.icon}</span><span class="nav-text">${i.label}</span></a>`
          )
          .join("")}
      `;
    })
    .join("");

  if (!document.querySelector('link[rel="icon"]')) {
    const icon = document.createElement("link");
    icon.rel = "icon";
    icon.type = "image/png";
    icon.href = "/assets/chargezone-icon.png";
    document.head.appendChild(icon);
  }

  const isSuperAdmin = me.user.role === "SUPER_ADMIN";

  const sidebar = document.createElement("aside");
  sidebar.className = "cert-sidebar";
  sidebar.innerHTML = `
    <div class="cert-brand">
      <img src="/assets/chargezone-icon.png" alt="ChargeZone" style="width:36px;height:36px;object-fit:contain;flex-shrink:0;" />
      <div class="cert-brand-text">
        <h2>ChargeRoam CertLab</h2>
        <span>OCPI 2.2.1 Compliance Lab</span>
      </div>
      <button type="button" class="cert-collapse-btn" id="certSidebarToggle" title="Collapse sidebar" aria-label="Collapse sidebar">‹</button>
    </div>
    <nav class="cert-nav">${navHtml}</nav>
    <div class="cert-sidebar-footer">
      <div class="cert-user-box">
        <strong>${window.CertAPI.esc(me.user.displayName || me.user.username)}</strong>
        <small>${window.CertAPI.esc(me.user.role.replace(/_/g, " "))}</small>
      </div>
      ${isSuperAdmin ? `<a href="/simulator/dashboard" class="cert-back-link" title="Jump to OCPI Simulator" style="color:var(--accent);font-weight:600;margin-bottom:4px"><span>⇄</span><span class="nav-text"> Jump to Simulator</span></a>` : ""}
      <a href="/welcome" class="cert-back-link" title="Back to Front Page"><span>←</span><span class="nav-text"> Back to Front Page</span></a>
    </div>
  `;

  const shell = document.getElementById("certShell");
  if (shell) {
    shell.prepend(sidebar);
    const savedCollapsed = (() => {
      try { return localStorage.getItem("cert_sidebar_collapsed") === "1"; } catch { return false; }
    })();
    if (savedCollapsed) shell.classList.add("sidebar-collapsed");
    const toggleBtn = document.getElementById("certSidebarToggle");
    const syncToggleTitle = () => {
      const isCol = shell.classList.contains("sidebar-collapsed");
      if (toggleBtn) {
        toggleBtn.title = isCol ? "Expand sidebar" : "Collapse sidebar";
        toggleBtn.setAttribute("aria-label", toggleBtn.title);
      }
    };
    syncToggleTitle();
    toggleBtn?.addEventListener("click", () => {
      const next = !shell.classList.contains("sidebar-collapsed");
      shell.classList.toggle("sidebar-collapsed", next);
      try { localStorage.setItem("cert_sidebar_collapsed", next ? "1" : "0"); } catch {}
      syncToggleTitle();
    });
  }

  const topbarTitle = document.getElementById("certPageTitle");
  const topbarSub = document.getElementById("certPageSubtitle");
  if (topbarTitle) topbarTitle.textContent = title;
  if (topbarSub) topbarSub.textContent = subtitle;

  // Inject unified top-right account bar (Theme toggle + User pill + Sign Out)
  // matching the exact top-right corner layout of the OCPI Simulator
  const topbar = document.querySelector(".cert-topbar");
  if (topbar && !topbar.querySelector("#certTopAccountBar")) {
    const rightWrap = document.createElement("div");
    rightWrap.className = "cert-topbar-right";

    const existingActions = [...topbar.children].find(
      (el) => !el.querySelector("#certPageTitle") && el !== rightWrap
    );
    if (existingActions) {
      existingActions.classList.add("cert-topbar-actions");
      rightWrap.appendChild(existingActions);
    }

    const bar = document.createElement("div");
    bar.id = "certTopAccountBar";
    bar.className = "top-header-account-bar";

    if (isSuperAdmin) {
      const jumpBtn = document.createElement("a");
      jumpBtn.href = "/simulator/dashboard";
      jumpBtn.className = "top-theme-btn";
      jumpBtn.title = "Jump to ChargeRoam OCPI Simulator (Super Admin)";
      jumpBtn.style.textDecoration = "none";
      jumpBtn.style.borderColor = "var(--accent)";
      jumpBtn.style.color = "var(--accent)";
      jumpBtn.innerHTML = `<span>⇄</span><span>Simulator</span>`;
      bar.appendChild(jumpBtn);
    }

    const themeBtn = document.createElement("button");
    themeBtn.type = "button";
    themeBtn.className = "top-theme-btn";
    themeBtn.setAttribute("data-cert-theme-toggle", "true");
    bar.appendChild(themeBtn);

    const userPill = document.createElement("div");
    userPill.className = "top-user-pill";
    userPill.innerHTML =
      `<span class="top-status-dot"></span>` +
      `<span>${window.CertAPI.esc(me.user.displayName || me.user.username)}</span>` +
      `<span class="top-role-tag">${window.CertAPI.esc(me.user.role.replace(/_/g, " "))}</span>`;
    bar.appendChild(userPill);

    const logoutBtn = document.createElement("button");
    logoutBtn.type = "button";
    logoutBtn.className = "top-logout-btn";
    logoutBtn.id = "certTopLogoutBtn";
    logoutBtn.title = "Sign out";
    logoutBtn.innerHTML =
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>` +
      `<polyline points="16 17 21 12 16 7"></polyline>` +
      `<line x1="21" y1="12" x2="9" y2="12"></line></svg>` +
      `<span>Sign Out</span>`;
    logoutBtn.addEventListener("click", async () => {
      try {
        await fetch("/api/certification/auth/logout", { method: "POST" });
      } catch (_) {}
      window.location.href = "/certification/login";
    });
    bar.appendChild(logoutBtn);

    rightWrap.appendChild(bar);
    topbar.appendChild(rightWrap);
  }

  // Bind and synchronize theme toggle button
  if (window.CertTheme) {
    window.CertTheme.bindButtons();
  }

  return me.user;
};
