const state = {
  user: null,
  authMode: "login",
  authPortal: window.location.pathname === "/admin" || window.location.hash === "#admin" ? "admin" : "user",
  view: "dashboard",
  filter: "all",
  search: "",
  serviceFilter: "all",
  dashboard: null,
  userPortalData: null,
  customers: [],
  activeMenuTicket: null,
  eventSource: null
};

function isAdminUser() {
  return Boolean(state.user && (state.user.role === "Administrator" || state.user.role === "Admin"));
}

const toast = document.getElementById("toast");
const sidebar = document.querySelector(".sidebar");
const queueList = document.getElementById("queueList");
const rowActionMenu = document.getElementById("rowActionMenu");
const notificationPopover = document.getElementById("notificationPopover");

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 2400);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : { error: await response.text() };

  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/api/auth/")) {
      setUnauthenticated();
    }
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

function setAuthenticated(user) {
  state.user = user;
  const admin = user && (user.role === "Administrator" || user.role === "Admin");
  document.body.classList.add("authenticated");
  document.body.classList.toggle("role-admin", Boolean(admin));
  document.body.classList.toggle("role-user", !admin);
  document.getElementById("authError").classList.add("hidden");
  document.getElementById("authForm").reset();

  if (user) {
    const initials = (user.displayName || user.username || "AM")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join("");
    document.getElementById("profileName").textContent = user.displayName || user.username;
    document.getElementById("profileRole").textContent = user.role || "User";
    document.getElementById("profileAvatar").textContent = initials || "AM";
    const bookingNameInput = document.getElementById("userBookingName");
    if (bookingNameInput) bookingNameInput.value = user.displayName || user.username;
  }

  const newApptLabel = document.querySelector("#newAppointment span");
  if (newApptLabel) newApptLabel.textContent = admin ? "New appointment" : "Get appointment";

  updateHeaderClock();
  switchView(admin ? "dashboard" : "user-portal");
  loadDashboard();
  connectLiveUpdates();
}

function setUnauthenticated() {
  state.user = null;
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  document.body.classList.remove("authenticated", "role-admin", "role-user");
  const usernameInput = document.getElementById("authUsername");
  if (usernameInput) usernameInput.focus();
}

async function checkAuth() {
  try {
    const data = await api("/api/auth/me");
    setAuthenticated(data.user);
  } catch {
    setUnauthenticated();
  }
}

function statusLabel(status) {
  if (status === "serving") return "In service";
  if (status === "completed") return "Completed";
  if (status === "cancelled") return "Cancelled";
  return "Waiting";
}

function statusClass(status) {
  return status === "serving" ? "in-service" : status;
}

function activitySvg(icon) {
  if (icon === "check") return '<svg viewBox="0 0 24 24"><path d="M7 12l3 3 7-7"/></svg>';
  if (icon === "plus") return '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
  if (icon === "edit") return '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
  if (icon === "trash") return '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3"/></svg>';
  return '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
}

function updateHeaderClock(settings) {
  const now = new Date();
  document.getElementById("todayDate").textContent = now.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long"
  });
  const hour = now.getHours();
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const displayName = state.user?.displayName || state.user?.username || settings?.adminName || "Alex Morgan";
  const firstName = displayName.split(/\s+/)[0] || "Alex";
  document.getElementById("greetingTitle").textContent = `${part}, ${firstName}`;
}

function updateProfileAndSettings(settings) {
  if (!settings) return;
  const displayName = state.user?.displayName || state.user?.username || settings.adminName || "Alex Morgan";
  const displayRole = state.user?.role || settings.adminRole || "Administrator";
  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("") || "AM";

  document.getElementById("brandName").textContent = settings.businessName || "Queue";
  document.getElementById("profileName").textContent = displayName;
  document.getElementById("profileRole").textContent = displayRole;
  document.getElementById("profileAvatar").textContent = initials;
  updateHeaderClock(settings);
}

function populateServiceFilter(queue) {
  const select = document.getElementById("dashboardServiceFilter");
  const current = select.value;
  const services = Array.from(new Set(queue.map((item) => item.service))).sort();
  select.innerHTML = '<option value="all">All services</option>' +
    services.map((svc) => `<option value="${escapeHtml(svc)}">${escapeHtml(svc)}</option>`).join("");
  if (services.includes(current)) {
    select.value = current;
  } else {
    state.serviceFilter = "all";
  }
}

function renderQueue(queue) {
  const searchLower = state.search.trim().toLowerCase();
  const visible = queue.filter((item) => {
    if (state.filter !== "all" && item.status !== state.filter) return false;
    if (state.serviceFilter !== "all" && item.service !== state.serviceFilter) return false;
    if (searchLower) {
      const hay = `${item.ticket} ${item.name} ${item.service}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  if (!visible.length) {
    queueList.innerHTML = '<div class="empty-state">No queue tickets match this view.</div>';
    return;
  }

  queueList.innerHTML = visible.map((item) => `
    <article class="queue-row" data-status="${escapeHtml(item.status)}">
      <span class="queue-number">${escapeHtml(item.ticket)}</span>
      <div class="customer">
        <div class="customer-avatar ${escapeHtml(item.avatar)}">${escapeHtml(item.initials)}</div>
        <div>
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.service)}</span>
        </div>
      </div>
      <div class="status-group">
        <span class="status ${escapeHtml(statusClass(item.status))}">${escapeHtml(statusLabel(item.status))}</span>
        <span class="time">${escapeHtml(item.detail)}</span>
      </div>
      <div class="row-actions">
        ${item.status === "serving" ? `<button class="mini-btn primary" type="button" data-quick-status="completed" data-ticket="${escapeHtml(item.ticket)}">Complete</button>` : ""}
        <button class="row-menu" type="button" data-ticket="${escapeHtml(item.ticket)}" aria-label="Open ${escapeHtml(item.name)} options">•••</button>
      </div>
    </article>
  `).join("");
}

function renderDashboard(data) {
  state.dashboard = data;

  document.getElementById("waitingCount").textContent = data.stats.waiting;
  document.getElementById("avgWaitCount").textContent = data.stats.averageWait;
  document.getElementById("servedCount").textContent = data.stats.served;
  document.getElementById("completionCount").textContent = data.stats.completion;

  const targetWait = Number(data.settings?.targetWaitMinutes || 15);
  document.getElementById("waitingTrend").textContent = `${data.stats.serving} in service`;
  document.getElementById("avgWaitTrend").textContent = `Target ${targetWait}m`;

  document.getElementById("allCount").textContent = data.counts.all;
  document.getElementById("waitingTabCount").textContent = data.counts.waiting;
  document.getElementById("servingTabCount").textContent = data.counts.serving;
  document.getElementById("completedTabCount").textContent = data.counts.completed;

  const dot = document.getElementById("notificationDot");
  dot.classList.toggle("hidden", !data.unreadNotifications);

  updateProfileAndSettings(data.settings);
  populateServiceFilter(data.queue);
  renderQueue(data.queue);

  const nextBadge = document.getElementById("nextTicketBadge");
  const nextPerson = document.getElementById("nextPerson");
  const nextDetails = document.getElementById("nextDetails");
  const serveBtn = document.getElementById("serveNext");
  const activeServing = data.servingItem || data.queue.find((item) => item.status === "serving") || null;

  if (data.next) {
    nextBadge.textContent = data.next.ticket;
    nextPerson.innerHTML = `
      <div class="customer-avatar ${escapeHtml(data.next.avatar)} large">${escapeHtml(data.next.initials)}</div>
      <div><strong>${escapeHtml(data.next.name)}</strong><span>${escapeHtml(data.next.service)}</span></div>
    `;
    nextDetails.innerHTML = `
      <div><span>Appointment</span><strong>${escapeHtml(data.next.appointment)}</strong></div>
      <div><span>Wait time</span><strong>${escapeHtml(data.next.wait)} min</strong></div>
    `;
  } else {
    nextBadge.textContent = "—";
    nextPerson.innerHTML = `
      <div class="customer-avatar lilac large">—</div>
      <div><strong>No one waiting</strong><span>All caught up</span></div>
    `;
    nextDetails.innerHTML = `
      <div><span>Appointment</span><strong>—</strong></div>
      <div><span>Wait time</span><strong>0 min</strong></div>
    `;
  }

  const completeBtn = document.getElementById("completeCurrent");
  if (activeServing) {
    serveBtn.disabled = true;
    serveBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg> Finish ${escapeHtml(activeServing.ticket)} first`;
    completeBtn.dataset.ticket = activeServing.ticket;
    completeBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 12l3 3 7-7"/></svg> Complete ${escapeHtml(activeServing.ticket)} · ${escapeHtml(activeServing.name)}`;
    completeBtn.classList.remove("hidden");
  } else if (data.next) {
    serveBtn.disabled = false;
    serveBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg> Serve next customer`;
    completeBtn.classList.add("hidden");
    delete completeBtn.dataset.ticket;
  } else {
    serveBtn.disabled = true;
    serveBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg> Serve next customer`;
    completeBtn.classList.add("hidden");
    delete completeBtn.dataset.ticket;
  }

  const activityList = document.getElementById("activityList");
  if (!data.activities.length) {
    activityList.innerHTML = '<div class="empty-state">No recent activity yet.</div>';
  } else {
    activityList.innerHTML = data.activities.map((activity) => `
      <div class="activity-item">
        <span class="activity-icon ${escapeHtml(activity.icon)}">${activitySvg(activity.icon)}</span>
        <div><strong>${escapeHtml(activity.title)}</strong><span>${escapeHtml(activity.detail)}</span></div>
      </div>
    `).join("");
  }

  if (state.view === "queue") renderFullQueueView();
}

function renderUserPortal(data) {
  state.userPortalData = data;
  document.getElementById("brandName").textContent = data.settings?.businessName || "Queue";
  document.getElementById("userWaitingCount").textContent = data.stats.waiting;
  document.getElementById("userAvgWaitCount").textContent = data.stats.averageWait;
  document.getElementById("userActiveCount").textContent = data.stats.myActive;
  updateHeaderClock(data.settings);

  const list = document.getElementById("userAppointmentsList");
  const items = data.myAppointments || [];
  if (!items.length) {
    list.innerHTML = '<div class="empty-state">You have no appointments yet. Use the form to get an appointment.</div>';
    return;
  }

  list.innerHTML = items.map((item) => `
    <article class="queue-row appointment-row">
      <span class="queue-number">${escapeHtml(item.ticket)}</span>
      <div class="customer">
        <div class="customer-avatar ${escapeHtml(item.avatar)}">${escapeHtml(item.initials)}</div>
        <div>
          <strong>${escapeHtml(item.service)}</strong>
          <span>${escapeHtml(item.name)}${item.notes ? ` · ${escapeHtml(item.notes)}` : ""}</span>
        </div>
      </div>
      <div class="status-group">
        <span class="status ${escapeHtml(statusClass(item.status))}">${escapeHtml(statusLabel(item.status))}</span>
        <span class="time">${item.positionInQueue ? `#${item.positionInQueue} in line` : escapeHtml(item.detail)}</span>
      </div>
      <div class="time">${escapeHtml(item.appointment)}</div>
      <div class="row-actions">
        ${item.status === "waiting" ? `<button class="mini-btn danger" type="button" data-cancel-own="${escapeHtml(item.ticket)}">Cancel</button>` : ""}
      </div>
    </article>
  `).join("");
}

async function loadDashboard() {
  try {
    const data = await api("/api/dashboard");
    if (data.userPortal) {
      renderUserPortal(data);
    } else {
      renderDashboard(data);
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function renderFullQueueView() {
  const container = document.getElementById("fullQueueList");
  const search = document.getElementById("fullQueueSearch").value;
  const status = document.getElementById("fullQueueStatus").value;
  try {
    const params = new URLSearchParams({ status, search });
    const data = await api(`/api/queue?${params.toString()}`);
    if (!data.queue.length) {
      container.innerHTML = '<div class="empty-state">No tickets found for these filters.</div>';
      return;
    }
    const hasActiveServing = Boolean(data.servingItem || data.queue.some((entry) => entry.status === "serving"));
    container.innerHTML = data.queue.map((item) => `
      <article class="queue-row appointment-row">
        <span class="queue-number">${escapeHtml(item.ticket)}</span>
        <div class="customer">
          <div class="customer-avatar ${escapeHtml(item.avatar)}">${escapeHtml(item.initials)}</div>
          <div><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.service)}</span></div>
        </div>
        <div class="status-group">
          <span class="status ${escapeHtml(statusClass(item.status))}">${escapeHtml(statusLabel(item.status))}</span>
          <span class="time">${escapeHtml(item.detail)}</span>
        </div>
        <div class="time">${escapeHtml(item.appointment)}</div>
        <div class="row-actions">
          ${item.status !== "serving" ? `<button class="mini-btn primary" type="button" data-quick-status="serving" data-ticket="${escapeHtml(item.ticket)}" ${hasActiveServing ? "disabled title=\"Complete current service first\"" : ""}>Serve</button>` : ""}
          ${item.status !== "completed" ? `<button class="mini-btn" type="button" data-quick-status="completed" data-ticket="${escapeHtml(item.ticket)}">Complete</button>` : ""}
          <button class="mini-btn danger" type="button" data-delete-ticket="${escapeHtml(item.ticket)}">Delete</button>
        </div>
      </article>
    `).join("");
  } catch (error) {
    showToast(error.message);
  }
}

async function loadCustomersView() {
  const container = document.getElementById("customersList");
  const search = document.getElementById("customerSearch").value;
  try {
    const params = search ? `?search=${encodeURIComponent(search)}` : "";
    const data = await api(`/api/customers${params}`);
    state.customers = data.customers;
    if (!data.customers.length) {
      container.innerHTML = '<div class="empty-state">No customers found.</div>';
      return;
    }
    container.innerHTML = data.customers.map((customer) => `
      <article class="queue-row customer-row">
        <div class="customer">
          <div class="customer-avatar ${escapeHtml(customer.avatar)}">${escapeHtml(customer.initials)}</div>
          <div>
            <strong>${escapeHtml(customer.name)}</strong>
            <span>${escapeHtml(customer.email || customer.phone || customer.notes || "No contact info")}</span>
          </div>
        </div>
        <div class="time">${escapeHtml(customer.phone || "—")}</div>
        <div class="time">${escapeHtml(customer.visitsCount)} visits</div>
        <div class="row-actions">
          <button class="mini-btn" type="button" data-edit-customer="${customer.id}">Edit</button>
          <button class="mini-btn danger" type="button" data-delete-customer="${customer.id}">Remove</button>
        </div>
      </article>
    `).join("");
  } catch (error) {
    showToast(error.message);
  }
}

async function loadAdminsView() {
  const container = document.getElementById("adminsList");
  try {
    const data = await api("/api/admins");
    if (!data.admins.length) {
      container.innerHTML = '<div class="empty-state">No admin accounts found.</div>';
      return;
    }
    container.innerHTML = data.admins.map((admin) => {
      const initials = (admin.displayName || admin.username || "AD")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0].toUpperCase())
        .join("");
      const isSelf = state.user && Number(state.user.id) === Number(admin.id);
      return `
        <article class="queue-row customer-row">
          <div class="customer">
            <div class="customer-avatar lilac">${escapeHtml(initials)}</div>
            <div>
              <strong>${escapeHtml(admin.displayName)}</strong>
              <span>${escapeHtml(admin.username)}</span>
            </div>
          </div>
          <div class="time">${escapeHtml(admin.role)}</div>
          <div class="time">${isSelf ? "Current session" : ""}</div>
          <div class="row-actions">
            ${!isSelf ? `<button class="mini-btn danger" type="button" data-delete-admin="${admin.id}">Remove</button>` : ""}
          </div>
        </article>
      `;
    }).join("");
  } catch (error) {
    showToast(error.message);
  }
}

function switchView(viewName) {
  state.view = viewName;
  document.querySelectorAll(".nav-item[data-view]").forEach((el) => {
    el.classList.toggle("active", el.dataset.view === viewName);
  });
  document.querySelectorAll(".view-section").forEach((section) => {
    section.classList.toggle("hidden", section.dataset.section !== viewName);
  });
  sidebar.classList.remove("open");

  if (viewName === "customers") loadCustomersView();
  if (viewName === "queue") renderFullQueueView();
  if (viewName === "admins") loadAdminsView();
}

function openModal(id) {
  document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id).classList.add("hidden");
}

function openAppointmentModal(ticketItem = null, prefillCustomer = null) {
  const form = document.getElementById("appointmentForm");
  const title = document.getElementById("appointmentModalTitle");
  const submitBtn = document.getElementById("appointmentSubmitBtn");

  form.reset();
  if (ticketItem) {
    title.textContent = `Edit ${ticketItem.ticket}`;
    submitBtn.textContent = "Save changes";
    form.ticket.value = ticketItem.ticket;
    form.name.value = ticketItem.name;
    form.service.value = ticketItem.service;
    form.appointment.value = ticketItem.appointment || "Now";
    form.notes.value = ticketItem.notes || "";
  } else {
    title.textContent = "New appointment";
    submitBtn.textContent = "Add to queue";
    form.ticket.value = "";
    form.name.value = prefillCustomer?.name || "";
    form.phone.value = prefillCustomer?.phone || "";
    form.service.value = "General Consultation";
    form.appointment.value = "Now";
  }
  openModal("appointmentModal");
  form.name.focus();
}

function openCustomerModal(customer = null) {
  const form = document.getElementById("customerForm");
  const title = document.getElementById("customerModalTitle");
  form.reset();
  if (customer) {
    title.textContent = "Edit customer";
    form.id.value = customer.id;
    form.name.value = customer.name;
    form.phone.value = customer.phone || "";
    form.email.value = customer.email || "";
    form.notes.value = customer.notes || "";
  } else {
    title.textContent = "Add customer";
    form.id.value = "";
  }
  openModal("customerModal");
  form.name.focus();
}

function closeRowMenu() {
  rowActionMenu.classList.add("hidden");
  state.activeMenuTicket = null;
}

function openRowMenu(button, ticket) {
  state.activeMenuTicket = ticket;
  const activeServing = state.dashboard?.queue.find((entry) => entry.status === "serving");
  const startBtn = rowActionMenu.querySelector('[data-action="serving"]');
  if (startBtn) {
    startBtn.disabled = Boolean(activeServing && activeServing.ticket !== ticket);
  }
  const rect = button.getBoundingClientRect();
  rowActionMenu.classList.remove("hidden");
  const menuWidth = rowActionMenu.offsetWidth || 175;
  const left = Math.min(window.innerWidth - menuWidth - 12, Math.max(12, rect.right - menuWidth));
  const top = Math.min(window.innerHeight - 200, rect.bottom + 6);
  rowActionMenu.style.left = `${left}px`;
  rowActionMenu.style.top = `${top}px`;
}

// Navigation handlers
document.querySelectorAll("[data-view]").forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    switchView(link.dataset.view);
  });
});

document.getElementById("mobileMenuBtn").addEventListener("click", () => sidebar.classList.toggle("open"));

// Tabs
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    state.filter = tab.dataset.filter;
    if (state.dashboard) renderQueue(state.dashboard.queue);
  });
});

// Dashboard Filter bar
document.getElementById("filterButton").addEventListener("click", () => {
  const bar = document.getElementById("dashboardFilterBar");
  const isHidden = bar.classList.toggle("hidden");
  document.getElementById("filterButton").setAttribute("aria-expanded", String(!isHidden));
  if (!isHidden) document.getElementById("dashboardSearch").focus();
});

document.getElementById("dashboardSearch").addEventListener("input", (e) => {
  state.search = e.target.value;
  if (state.dashboard) renderQueue(state.dashboard.queue);
});

document.getElementById("dashboardServiceFilter").addEventListener("change", (e) => {
  state.serviceFilter = e.target.value;
  if (state.dashboard) renderQueue(state.dashboard.queue);
});

document.getElementById("clearDashboardFilter").addEventListener("click", () => {
  state.search = "";
  state.serviceFilter = "all";
  document.getElementById("dashboardSearch").value = "";
  document.getElementById("dashboardServiceFilter").value = "all";
  if (state.dashboard) renderQueue(state.dashboard.queue);
});

document.getElementById("viewAll").addEventListener("click", () => switchView("queue"));

// Serve Next Customer & Complete Current Service
document.getElementById("serveNext").addEventListener("click", async () => {
  try {
    const data = await api("/api/queue/serve-next", { method: "POST", body: "{}" });
    renderDashboard(data);
    showToast(`Now serving ${data.served.name} (${data.served.ticket})`);
  } catch (error) {
    showToast(error.message);
  }
});

document.getElementById("completeCurrent").addEventListener("click", async (event) => {
  const ticket = event.currentTarget.dataset.ticket;
  if (!ticket) return;
  try {
    const data = await api(`/api/queue/${encodeURIComponent(ticket)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status: "completed" })
    });
    renderDashboard(data);
    showToast(`Completed ${ticket}`);
  } catch (error) {
    showToast(error.message);
  }
});

// Modal triggers
document.getElementById("newAppointment").addEventListener("click", () => {
  if (!isAdminUser()) {
    switchView("user-portal");
    document.getElementById("userBookingName")?.focus();
    return;
  }
  openAppointmentModal();
});
document.getElementById("addCustomerBtn").addEventListener("click", () => openCustomerModal());
document.getElementById("addAdminBtn").addEventListener("click", () => {
  const form = document.getElementById("adminForm");
  form.reset();
  openModal("adminModal");
  form.displayName.focus();
});

document.getElementById("userAppointmentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    const data = await api("/api/appointments", {
      method: "POST",
      body: JSON.stringify({
        name: form.name.value.trim(),
        service: form.service.value,
        appointment: form.appointment.value.trim() || "Now",
        phone: form.phone.value.trim(),
        notes: form.notes.value.trim()
      })
    });
    renderUserPortal(data);
    form.phone.value = "";
    form.notes.value = "";
    showToast(`Appointment booked! Ticket ${data.item.ticket}`);
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
});

document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) backdrop.classList.add("hidden");
  });
});

// Appointment Form Submit (Create or Edit)
document.getElementById("appointmentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const ticket = form.ticket.value.trim();
  const payload = {
    name: form.name.value.trim(),
    service: form.service.value.trim(),
    appointment: form.appointment.value.trim() || "Now",
    phone: form.phone.value.trim(),
    notes: form.notes.value.trim()
  };

  try {
    let data;
    if (ticket) {
      data = await api(`/api/queue/${encodeURIComponent(ticket)}`, {
        method: "PATCH",
        body: JSON.stringify(payload)
      });
      showToast(`Updated ${ticket}`);
    } else {
      data = await api("/api/appointments", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      showToast(`${payload.name} added (${data.item.ticket})`);
    }
    closeModal("appointmentModal");
    if (data.userPortal) {
      renderUserPortal(data);
    } else {
      renderDashboard(data);
    }
  } catch (error) {
    showToast(error.message);
  }
});

// Customer Form Submit
document.getElementById("customerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const id = form.id.value.trim();
  const payload = {
    name: form.name.value.trim(),
    phone: form.phone.value.trim(),
    email: form.email.value.trim(),
    notes: form.notes.value.trim()
  };

  try {
    if (id) {
      await api(`/api/customers/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      showToast("Customer updated");
    } else {
      await api("/api/customers", { method: "POST", body: JSON.stringify(payload) });
      showToast("Customer added");
    }
    closeModal("customerModal");
    loadCustomersView();
  } catch (error) {
    showToast(error.message);
  }
});

function validatePasswordClient(password) {
  const value = String(password || "");
  if (value.length < 8) return "Password must be at least 8 characters";
  if (value.length > 128) return "Password must be 128 characters or fewer";
  if (/\s/.test(value)) return "Password cannot contain spaces";
  if (!/[A-Z]/.test(value)) return "Password must include at least one uppercase letter";
  if (!/[a-z]/.test(value)) return "Password must include at least one lowercase letter";
  if (!/[0-9]/.test(value)) return "Password must include at least one number";
  if (!/[^A-Za-z0-9]/.test(value)) return "Password must include at least one special character";
  return null;
}

function updatePasswordRulesUI(password) {
  const rulesBox = document.getElementById("passwordRules");
  if (!rulesBox) return;
  const value = String(password || "");
  const checks = {
    length: value.length >= 8 && !/\s/.test(value),
    case: /[A-Z]/.test(value) && /[a-z]/.test(value),
    number: /[0-9]/.test(value),
    special: /[^A-Za-z0-9]/.test(value)
  };
  rulesBox.querySelectorAll("li[data-rule]").forEach((li) => {
    li.classList.toggle("valid", Boolean(checks[li.dataset.rule]));
  });
}

// Admin Form Submit
document.getElementById("adminForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const passwordError = validatePasswordClient(form.password.value);
  if (passwordError) {
    showToast(passwordError);
    form.password.focus();
    return;
  }
  try {
    const data = await api("/api/admins", {
      method: "POST",
      body: JSON.stringify({
        displayName: form.displayName.value.trim(),
        username: form.username.value.trim(),
        password: form.password.value
      })
    });
    closeModal("adminModal");
    showToast(`Created admin ${data.admin.username}`);
    loadAdminsView();
  } catch (error) {
    showToast(error.message);
  }
});

// Queue list row menu delegation
queueList.addEventListener("click", (event) => {
  const button = event.target.closest(".row-menu");
  if (!button) return;
  event.stopPropagation();
  if (state.activeMenuTicket === button.dataset.ticket && !rowActionMenu.classList.contains("hidden")) {
    closeRowMenu();
  } else {
    openRowMenu(button, button.dataset.ticket);
  }
});

rowActionMenu.addEventListener("click", async (event) => {
  const btn = event.target.closest("button[data-action]");
  if (!btn || !state.activeMenuTicket) return;
  const ticket = state.activeMenuTicket;
  const action = btn.dataset.action;
  closeRowMenu();

  if (action === "edit") {
    const item = state.dashboard?.queue.find((entry) => entry.ticket === ticket);
    if (item) openAppointmentModal(item);
    return;
  }

  try {
    let data;
    if (action === "delete") {
      data = await api(`/api/queue/${encodeURIComponent(ticket)}`, { method: "DELETE" });
      showToast(`Removed ${ticket}`);
    } else {
      data = await api(`/api/queue/${encodeURIComponent(ticket)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: action })
      });
      showToast(`${ticket} moved to ${statusLabel(action).toLowerCase()}`);
    }
    renderDashboard(data);
  } catch (error) {
    showToast(error.message);
  }
});

// Delegated quick actions in Appointments, Customers, and Full Queue views
document.querySelector(".main").addEventListener("click", async (event) => {
  const statusBtn = event.target.closest("[data-quick-status]");
  if (statusBtn) {
    const { ticket, quickStatus } = statusBtn.dataset;
    try {
      const data = await api(`/api/queue/${encodeURIComponent(ticket)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: quickStatus })
      });
      renderDashboard(data);
      showToast(`${ticket} updated to ${statusLabel(quickStatus).toLowerCase()}`);
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  const editTicketBtn = event.target.closest("[data-edit-ticket]");
  if (editTicketBtn) {
    const item = state.dashboard?.queue.find((entry) => entry.ticket === editTicketBtn.dataset.editTicket);
    if (item) openAppointmentModal(item);
    return;
  }

  const deleteTicketBtn = event.target.closest("[data-delete-ticket]");
  if (deleteTicketBtn) {
    const ticket = deleteTicketBtn.dataset.deleteTicket;
    try {
      const data = await api(`/api/queue/${encodeURIComponent(ticket)}`, { method: "DELETE" });
      renderDashboard(data);
      showToast(`Deleted ${ticket}`);
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  const editCustomerBtn = event.target.closest("[data-edit-customer]");
  if (editCustomerBtn) {
    const id = Number(editCustomerBtn.dataset.editCustomer);
    const customer = state.customers.find((c) => c.id === id);
    if (customer) openCustomerModal(customer);
    return;
  }

  const cancelOwnBtn = event.target.closest("[data-cancel-own]");
  if (cancelOwnBtn) {
    const ticket = cancelOwnBtn.dataset.cancelOwn;
    try {
      const data = await api(`/api/queue/${encodeURIComponent(ticket)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled" })
      });
      renderUserPortal(data);
      showToast(`Cancelled ${ticket}`);
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  const deleteAdminBtn = event.target.closest("[data-delete-admin]");
  if (deleteAdminBtn) {
    const id = Number(deleteAdminBtn.dataset.deleteAdmin);
    try {
      await api(`/api/admins/${id}`, { method: "DELETE" });
      showToast("Admin removed");
      loadAdminsView();
    } catch (error) {
      showToast(error.message);
    }
    return;
  }

  const deleteCustomerBtn = event.target.closest("[data-delete-customer]");
  if (deleteCustomerBtn) {
    const id = Number(deleteCustomerBtn.dataset.deleteCustomer);
    try {
      await api(`/api/customers/${id}`, { method: "DELETE" });
      showToast("Customer removed");
      loadCustomersView();
    } catch (error) {
      showToast(error.message);
    }
  }
});

// Search/Filter listeners for secondary views
document.getElementById("customerSearch").addEventListener("input", loadCustomersView);
document.getElementById("fullQueueSearch").addEventListener("input", renderFullQueueView);
document.getElementById("fullQueueStatus").addEventListener("change", renderFullQueueView);

// Notifications popover
async function refreshNotifications() {
  try {
    const data = await api("/api/notifications");
    const list = document.getElementById("notificationList");
    document.getElementById("notificationDot").classList.toggle("hidden", !data.unreadNotifications);
    if (!data.notifications.length) {
      list.innerHTML = '<div class="empty-state">No notifications.</div>';
      return;
    }
    list.innerHTML = data.notifications.map((n) => `
      <div class="notif-item ${n.read ? "" : "unread"}">
        <strong>${escapeHtml(n.title)}</strong>
        <span>${escapeHtml(n.message)}</span>
        <small>${escapeHtml(n.relativeTime)}</small>
      </div>
    `).join("");
  } catch (error) {
    showToast(error.message);
  }
}

document.getElementById("notificationButton").addEventListener("click", async (event) => {
  event.stopPropagation();
  const isHidden = notificationPopover.classList.toggle("hidden");
  document.getElementById("notificationButton").setAttribute("aria-expanded", String(!isHidden));
  if (!isHidden) await refreshNotifications();
});

document.getElementById("markNotificationsRead").addEventListener("click", async () => {
  try {
    await api("/api/notifications/read", { method: "POST", body: "{}" });
    await refreshNotifications();
  } catch (error) {
    showToast(error.message);
  }
});

// View all activity modal
document.getElementById("viewAllActivityBtn").addEventListener("click", async () => {
  try {
    const data = await api("/api/activities");
    const container = document.getElementById("fullActivityList");
    container.innerHTML = data.activities.length
      ? data.activities.map((activity) => `
          <div class="activity-item">
            <span class="activity-icon ${escapeHtml(activity.icon)}">${activitySvg(activity.icon)}</span>
            <div><strong>${escapeHtml(activity.title)}</strong><span>${escapeHtml(activity.detail)}</span></div>
          </div>
        `).join("")
      : '<div class="empty-state">No activity recorded yet.</div>';
    openModal("activityModal");
  } catch (error) {
    showToast(error.message);
  }
});

// Global close handlers
document.addEventListener("click", (event) => {
  if (!rowActionMenu.contains(event.target)) closeRowMenu();
  if (!notificationPopover.contains(event.target) && !event.target.closest("#notificationButton")) {
    notificationPopover.classList.add("hidden");
    document.getElementById("notificationButton").setAttribute("aria-expanded", "false");
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeRowMenu();
    notificationPopover.classList.add("hidden");
    document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
  }
});

// Auth Form & Controls
const authForm = document.getElementById("authForm");
const authError = document.getElementById("authError");
const authPasswordInput = document.getElementById("authPassword");

function syncAuthCardText() {
  const isAdminTab = state.authPortal === "admin";
  const isRegister = state.authMode === "register";

  document.querySelectorAll(".auth-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.portal === state.authPortal);
  });

  document.getElementById("authDisplayNameField").classList.toggle("hidden", !isRegister);
  document.getElementById("passwordRules").classList.toggle("hidden", !isRegister);
  document.getElementById("authModeToggle").classList.remove("hidden");
  updatePasswordRulesUI(authPasswordInput.value);

  if (isAdminTab) {
    document.getElementById("authSubtitle").textContent = isRegister
      ? "Create your own Admin account"
      : "Sign in as Admin for full queue control";
    document.getElementById("authSubmitBtn").textContent = isRegister ? "Create admin account" : "Sign in as Admin";
    document.getElementById("authModeToggle").textContent = isRegister
      ? "Already have an admin account? Sign in"
      : "Create your own admin login";
  } else {
    document.getElementById("authSubtitle").textContent = isRegister
      ? "Create a user account to book appointments"
      : "Sign in as User to book an appointment";
    document.getElementById("authSubmitBtn").textContent = isRegister ? "Create user account" : "Sign in as User";
    document.getElementById("authModeToggle").textContent = isRegister
      ? "Already have an account? Sign in"
      : "Need an account? Create one";
  }
  authPasswordInput.setAttribute("autocomplete", isRegister ? "new-password" : "current-password");
  authError.classList.add("hidden");
}

authPasswordInput.addEventListener("input", () => {
  if (state.authMode === "register") {
    updatePasswordRulesUI(authPasswordInput.value);
  }
});

document.querySelectorAll(".auth-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    state.authPortal = tab.dataset.portal;
    state.authMode = "login";
    syncAuthCardText();
  });
});

document.getElementById("togglePasswordBtn").addEventListener("click", (event) => {
  const isPassword = authPasswordInput.type === "password";
  authPasswordInput.type = isPassword ? "text" : "password";
  event.currentTarget.textContent = isPassword ? "Hide" : "Show";
});

document.getElementById("authModeToggle").addEventListener("click", () => {
  state.authMode = state.authMode === "login" ? "register" : "login";
  syncAuthCardText();
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authError.classList.add("hidden");
  const submitBtn = document.getElementById("authSubmitBtn");
  submitBtn.disabled = true;

  if (state.authMode === "register") {
    const passwordError = validatePasswordClient(authForm.password.value);
    if (passwordError) {
      authError.textContent = passwordError;
      authError.classList.remove("hidden");
      submitBtn.disabled = false;
      return;
    }
  }

  try {
    const isAdminTab = state.authPortal === "admin";
    const endpoint = state.authMode === "register"
      ? (isAdminTab ? "/api/auth/register-admin" : "/api/auth/register")
      : "/api/auth/login";
    const payload = {
      username: authForm.username.value.trim(),
      password: authForm.password.value
    };
    if (state.authMode === "register") {
      payload.displayName = authForm.displayName.value.trim();
    } else {
      payload.portal = state.authPortal;
    }
    const data = await api(endpoint, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    setAuthenticated(data.user);
    showToast(`Welcome, ${data.user.displayName || data.user.username}`);
  } catch (error) {
    authError.textContent = error.message;
    authError.classList.remove("hidden");
  } finally {
    submitBtn.disabled = false;
  }
});

syncAuthCardText();

document.getElementById("logoutButton").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
  } catch {}
  setUnauthenticated();
  showToast("Signed out");
});

// Live SSE connection
function connectLiveUpdates() {
  if (typeof EventSource === "undefined" || !state.user) return;
  if (state.eventSource) {
    state.eventSource.close();
  }
  const liveDot = document.getElementById("liveDot");
  const liveText = document.getElementById("liveStatusText");
  const source = new EventSource("/api/events");
  state.eventSource = source;

  source.addEventListener("open", () => {
    liveDot.classList.remove("offline");
    liveText.textContent = "Live updates";
  });

  source.addEventListener("update", () => {
    loadDashboard();
    if (state.view === "customers") loadCustomersView();
  });

  source.addEventListener("error", () => {
    liveDot.classList.remove("offline");
    liveText.textContent = "Live updates";
  });

  if (!state.pollTimer) {
    state.pollTimer = setInterval(() => {
      if (!state.user) return;
      loadDashboard();
      if (state.view === "customers") loadCustomersView();
    }, 10000);
  }
}

updateHeaderClock();
checkAuth();
