const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createApp } = require("../backend/server");
const { hydrateQueueRow, getInitials, pickAvatar, hashPassword, verifyPassword, isValidEmail, validatePassword } = require("../backend/db");

function createInMemoryRepo() {
  let nextCustId = 7;
  let nextTicketNum = 106;
  let nextUserId = 3;
  let nextSessionNum = 1;
  const now = Date.now();
  const min = 60000;

  const users = [
    {
      id: 1,
      username: "admin@queue.com",
      password_hash: hashPassword("admin123"),
      display_name: "Alex Morgan",
      role: "Administrator"
    },
    {
      id: 2,
      username: "user@queue.com",
      password_hash: hashPassword("user123"),
      display_name: "Demo User",
      role: "User"
    }
  ];
  const sessions = new Map();

  const settings = {
    businessName: "Queue",
    adminName: "Alex Morgan",
    adminRole: "Administrator",
    targetWaitMinutes: "15",
    deskLabel: "Counter 1",
    autoNotify: "true"
  };

  const customers = [
    { id: 1, name: "Sarah Wilson", phone: "(555) 201-4410", email: "sarah@example.com", notes: "", created_at: now - 120 * min },
    { id: 2, name: "James Miller", phone: "(555) 318-9921", email: "james@example.com", notes: "", created_at: now - 110 * min },
    { id: 3, name: "Emma Chen", phone: "(555) 482-1044", email: "emma@example.com", notes: "", created_at: now - 100 * min },
    { id: 4, name: "Robert Brown", phone: "(555) 574-8820", email: "robert@example.com", notes: "", created_at: now - 90 * min },
    { id: 5, name: "Olivia Davis", phone: "(555) 693-1129", email: "olivia@example.com", notes: "", created_at: now - 80 * min },
    { id: 6, name: "Daniel Harris", phone: "(555) 740-3305", email: "daniel@example.com", notes: "", created_at: now - 70 * min }
  ];

  const queueItems = [
    { id: 1, ticket: "A-101", customer_id: 1, created_by_user_id: null, name: "Sarah Wilson", service: "General Consultation", status: "serving", appointment_time: "10:32 AM", notes: "", avatar: "lilac", initials: "SW", created_at: now - 25 * min, started_at: now - 14 * min, completed_at: null },
    { id: 2, ticket: "A-102", customer_id: 2, created_by_user_id: null, name: "James Miller", service: "Document Verification", status: "waiting", appointment_time: "10:45 AM", notes: "", avatar: "peach", initials: "JM", created_at: now - 16 * min, started_at: null, completed_at: null },
    { id: 3, ticket: "A-103", customer_id: 3, created_by_user_id: null, name: "Emma Chen", service: "Account Opening", status: "waiting", appointment_time: "10:50 AM", notes: "", avatar: "mint", initials: "EC", created_at: now - 12 * min, started_at: null, completed_at: null },
    { id: 4, ticket: "A-104", customer_id: 4, created_by_user_id: null, name: "Robert Brown", service: "Loan Application", status: "waiting", appointment_time: "10:41 AM", notes: "", avatar: "blue-avatar", initials: "RB", created_at: now - 19 * min, started_at: null, completed_at: null },
    { id: 5, ticket: "A-105", customer_id: 5, created_by_user_id: null, name: "Olivia Davis", service: "Card Replacement", status: "waiting", appointment_time: "10:55 AM", notes: "", avatar: "rose", initials: "OD", created_at: now - 8 * min, started_at: null, completed_at: null },
    { id: 6, ticket: "A-098", customer_id: 6, created_by_user_id: null, name: "Daniel Harris", service: "General Consultation", status: "completed", appointment_time: "10:28 AM", notes: "", avatar: "sky", initials: "DH", created_at: now - 38 * min, started_at: now - 28 * min, completed_at: now - 2 * min }
  ];

  const activities = [];
  const notifications = [{ id: 1, title: "Queue active", message: "3 waiting", read: false, relativeTime: "5 min ago", createdAt: now - 5 * min }];

  return {
    async ping() { return true; },
    async close() {},
    async authenticateUser(username, password) {
      const cleanUser = String(username || "").trim().toLowerCase();
      if (!isValidEmail(cleanUser)) {
        throw Object.assign(new Error("Please enter a valid email address"), { statusCode: 400 });
      }
      const u = users.find((entry) => entry.username === cleanUser);
      if (!u || !verifyPassword(password, u.password_hash)) {
        throw Object.assign(new Error("Invalid email or password"), { statusCode: 401 });
      }
      return { id: u.id, username: u.username, displayName: u.display_name, role: u.role };
    },
    async registerUser({ username, password, displayName }) {
      const cleanUser = String(username || "").trim().toLowerCase();
      if (!isValidEmail(cleanUser)) {
        throw Object.assign(new Error("Please enter a valid email address"), { statusCode: 400 });
      }
      const passwordError = validatePassword(password);
      if (passwordError) {
        throw Object.assign(new Error(passwordError), { statusCode: 400 });
      }
      if (users.some((u) => u.username === cleanUser)) {
        throw Object.assign(new Error("An account with this email already exists"), { statusCode: 409 });
      }
      const u = {
        id: nextUserId++,
        username: cleanUser,
        password_hash: hashPassword(password),
        display_name: displayName || cleanUser.split("@")[0],
        role: "User"
      };
      users.push(u);
      return { id: u.id, username: u.username, displayName: u.display_name, role: u.role };
    },
    async createAdminAccount({ username, password, displayName }) {
      const cleanUser = String(username || "").trim().toLowerCase();
      if (!isValidEmail(cleanUser)) {
        throw Object.assign(new Error("Please enter a valid email address"), { statusCode: 400 });
      }
      const passwordError = validatePassword(password);
      if (passwordError) {
        throw Object.assign(new Error(passwordError), { statusCode: 400 });
      }
      if (users.some((u) => u.username === cleanUser)) {
        throw Object.assign(new Error("An account with this email already exists"), { statusCode: 409 });
      }
      const u = {
        id: nextUserId++,
        username: cleanUser,
        password_hash: hashPassword(password),
        display_name: displayName || cleanUser.split("@")[0],
        role: "Administrator"
      };
      users.push(u);
      return { id: u.id, username: u.username, displayName: u.display_name, role: u.role, createdAt: Date.now() };
    },
    async listAdmins() {
      return users
        .filter((u) => u.role === "Administrator" || u.role === "Admin")
        .map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, createdAt: Date.now() }));
    },
    async deleteAdminAccount(idParam, currentUserId) {
      const id = Number(idParam);
      if (id === Number(currentUserId)) {
        throw Object.assign(new Error("You cannot delete the currently signed-in admin account"), { statusCode: 400 });
      }
      const idx = users.findIndex((u) => u.id === id && (u.role === "Administrator" || u.role === "Admin"));
      if (idx === -1) throw Object.assign(new Error("Admin account not found"), { statusCode: 404 });
      users.splice(idx, 1);
      return { deleted: id };
    },
    async createSession(userId) {
      const token = `tok_${nextSessionNum++}`;
      sessions.set(token, userId);
      return token;
    },
    async getSessionUser(token) {
      const uid = sessions.get(token);
      if (!uid) return null;
      const u = users.find((entry) => entry.id === uid);
      return u ? { id: u.id, username: u.username, displayName: u.display_name, role: u.role } : null;
    },
    async deleteSession(token) {
      sessions.delete(token);
    },
    async getDashboardData() {
      const visible = queueItems.filter((i) => i.status !== "cancelled").map((r) => hydrateQueueRow(r));
      const waiting = visible.filter((i) => i.status === "waiting");
      const serving = visible.filter((i) => i.status === "serving");
      const completed = visible.filter((i) => i.status === "completed");
      return {
        stats: {
          waiting: waiting.length,
          serving: serving.length,
          averageWait: waiting.length ? Math.round(waiting.reduce((s, i) => s + i.wait, 0) / waiting.length) : 0,
          served: completed.length,
          completion: visible.length ? Math.round((completed.length / visible.length) * 100) : 0
        },
        counts: { all: visible.length, waiting: waiting.length, serving: serving.length, completed: completed.length },
        queue: visible,
        next: waiting[0] || null,
        servingItem: serving[0] || null,
        activities: activities.slice(0, 5),
        unreadNotifications: notifications.filter((n) => !n.read).length,
        settings: { ...settings }
      };
    },
    async getUserDashboardData(user) {
      const visible = queueItems.filter((i) => i.status !== "cancelled").map((r) => hydrateQueueRow(r));
      const waiting = visible.filter((i) => i.status === "waiting");
      const myAppointments = queueItems
        .filter((i) => i.created_by_user_id === user.id)
        .map((r) => {
          const item = hydrateQueueRow(r);
          const idx = waiting.findIndex((w) => w.ticket === item.ticket);
          return { ...item, positionInQueue: idx >= 0 ? idx + 1 : null };
        });
      return {
        userPortal: true,
        stats: {
          waiting: waiting.length,
          averageWait: waiting.length ? Math.round(waiting.reduce((s, i) => s + i.wait, 0) / waiting.length) : 0,
          myTotal: myAppointments.length,
          myActive: myAppointments.filter((a) => a.status === "waiting" || a.status === "serving").length
        },
        myAppointments,
        settings: { businessName: settings.businessName, deskLabel: settings.deskLabel, targetWaitMinutes: settings.targetWaitMinutes }
      };
    },
    async listQueue({ status = "all", search = "" } = {}) {
      return queueItems
        .filter((i) => status === "all" || i.status === status)
        .filter((i) => !search || `${i.ticket} ${i.name} ${i.service}`.toLowerCase().includes(search.toLowerCase()))
        .map((r) => hydrateQueueRow(r));
    },
    async createQueueItem(payload, createdByUserId = null) {
      const name = String(payload.name || "").trim();
      const service = String(payload.service || "").trim();
      if (!name || !service) throw Object.assign(new Error("Name and service are required"), { statusCode: 400 });
      const ticket = `A-${nextTicketNum++}`;
      const row = {
        id: queueItems.length + 1,
        ticket,
        customer_id: null,
        created_by_user_id: createdByUserId,
        name,
        service,
        status: "waiting",
        appointment_time: payload.appointment || "Now",
        notes: payload.notes || "",
        avatar: pickAvatar(name + ticket),
        initials: getInitials(name),
        created_at: Date.now(),
        started_at: null,
        completed_at: null
      };
      queueItems.push(row);
      return hydrateQueueRow(row);
    },
    async serveNextCustomer() {
      const active = queueItems.find((i) => i.status === "serving");
      if (active) {
        throw Object.assign(new Error(`Complete current service (${active.ticket} · ${active.name}) before starting the next customer`), { statusCode: 409 });
      }
      const row = queueItems.find((i) => i.status === "waiting");
      if (!row) throw Object.assign(new Error("There are no waiting customers"), { statusCode: 409 });
      row.status = "serving";
      row.started_at = Date.now();
      return hydrateQueueRow(row);
    },
    async updateQueueStatus(ticket, status) {
      const row = queueItems.find((i) => i.ticket === ticket.toUpperCase());
      if (!row) throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
      if (status === "serving" && row.status !== "serving") {
        const active = queueItems.find((i) => i.status === "serving" && i.id !== row.id);
        if (active) {
          throw Object.assign(new Error(`Complete current service (${active.ticket} · ${active.name}) before starting another customer`), { statusCode: 409 });
        }
        row.started_at = Date.now();
      }
      row.status = status;
      if (status === "completed") row.completed_at = Date.now();
      return hydrateQueueRow(row);
    },
    async cancelOwnTicket(ticket, userId) {
      const row = queueItems.find((i) => i.ticket === ticket.toUpperCase());
      if (!row) throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
      if (row.created_by_user_id !== userId) throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
      if (row.status !== "waiting") throw Object.assign(new Error("Only waiting appointments can be cancelled"), { statusCode: 409 });
      row.status = "cancelled";
      return hydrateQueueRow(row);
    },
    async updateQueueItem(ticket, patch) {
      const row = queueItems.find((i) => i.ticket === ticket.toUpperCase());
      if (!row) throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
      if (patch.service) row.service = patch.service;
      if (patch.notes !== undefined) row.notes = patch.notes;
      return hydrateQueueRow(row);
    },
    async deleteQueueItem(ticket) {
      const idx = queueItems.findIndex((i) => i.ticket === ticket.toUpperCase());
      if (idx === -1) throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
      queueItems.splice(idx, 1);
      return { deleted: ticket.toUpperCase() };
    },
    async listCustomers(search = "") {
      return customers
        .filter((c) => !search || c.name.toLowerCase().includes(search.toLowerCase()))
        .map((c) => ({ ...c, initials: getInitials(c.name), avatar: pickAvatar(c.name), visitsCount: 0 }));
    },
    async createCustomer(payload) {
      if (!payload.name) throw Object.assign(new Error("Customer name is required"), { statusCode: 400 });
      const c = { id: nextCustId++, name: payload.name, phone: payload.phone || "", email: payload.email || "", notes: payload.notes || "", created_at: Date.now() };
      customers.push(c);
      return { ...c, initials: getInitials(c.name), avatar: pickAvatar(c.name), visitsCount: 0 };
    },
    async updateCustomer(id, patch) {
      const c = customers.find((x) => x.id === Number(id));
      if (!c) throw Object.assign(new Error("Customer not found"), { statusCode: 404 });
      Object.assign(c, patch);
      return c;
    },
    async deleteCustomer(id) {
      const idx = customers.findIndex((x) => x.id === Number(id));
      if (idx === -1) throw Object.assign(new Error("Customer not found"), { statusCode: 404 });
      customers.splice(idx, 1);
      return { deleted: Number(id) };
    },
    async listActivities() { return activities; },
    async listNotifications() { return notifications; },
    async markNotificationsRead() {
      notifications.forEach((n) => { n.read = true; });
      return notifications;
    },
    async getSettings() { return { ...settings }; },
    async updateSettings(patch) {
      Object.assign(settings, patch);
      return { ...settings };
    }
  };
}

async function startTestServer() {
  const db = createInMemoryRepo();
  const server = createApp(db, path.resolve(__dirname, "..", "frontend"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

test("Authentication flow, Admin vs User portal checks, and sign-out", async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    const meBefore = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(meBefore.status, 401);

    const dashBefore = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(dashBefore.status, 401);

    const nonEmailLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123", portal: "admin" })
    });
    assert.equal(nonEmailLogin.status, 400);

    const wrongPortal = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user@queue.com", password: "user123", portal: "admin" })
    });
    assert.equal(wrongPortal.status, 403);

    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin@queue.com", password: "admin123", portal: "admin" })
    });
    assert.equal(goodLogin.status, 200);
    const cookieHeader = goodLogin.headers.get("set-cookie").split(";")[0];

    const meAfter = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookieHeader } });
    assert.equal(meAfter.status, 200);

    const badReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "notanemail", password: "Secret@123", displayName: "Jane Doe" })
    });
    assert.equal(badReg.status, 400);

    for (const weakPass of ["short", "alllowercase1!", "ALLUPPERCASE1!", "NoNumber!Aa", "NoSpecial1Aa", "Has Space1!a"]) {
      const weakRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "weak@example.com", password: weakPass, displayName: "Jane Doe" })
      });
      assert.equal(weakRes.status, 400);
    }

    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "staff1@example.com", password: "Secret@123", displayName: "Jane Doe" })
    });
    assert.equal(reg.status, 201);
    const regBody = await reg.json();
    assert.equal(regBody.user.role, "User");

    const dupReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "staff1@example.com", password: "Secret@123" })
    });
    assert.equal(dupReg.status, 409);

    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookieHeader }
    });
    assert.equal(logout.status, 200);

    const dashAfterLogout = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookieHeader } });
    assert.equal(dashAfterLogout.status, 401);
  } finally {
    await close();
  }
});

test("User login can book & cancel own appointment but is blocked from admin endpoints", async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "user@queue.com", password: "user123", portal: "user" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const authHeaders = { Cookie: cookie };

    const userDash = await fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders });
    assert.equal(userDash.status, 200);
    const userDashData = await userDash.json();
    assert.equal(userDashData.userPortal, true);
    assert.equal(userDashData.myAppointments.length, 0);

    // User books an appointment
    const bookRes = await fetch(`${baseUrl}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ service: "Account Opening", appointment: "11:30 AM" })
    });
    assert.equal(bookRes.status, 201);
    const booked = await bookRes.json();
    assert.equal(booked.item.ticket, "A-106");
    assert.equal(booked.myAppointments.length, 1);
    assert.equal(booked.myAppointments[0].positionInQueue, 5);

    // User blocked from admin routes
    assert.equal((await fetch(`${baseUrl}/api/queue/serve-next`, { method: "POST", headers: authHeaders, body: "{}" })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/customers`, { headers: authHeaders })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admins`, { headers: authHeaders })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/queue/A-102/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ status: "cancelled" })
    })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/queue/A-106/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ status: "serving" })
    })).status, 403);

    // User can cancel their own waiting appointment
    const cancelOwn = await fetch(`${baseUrl}/api/queue/A-106/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ status: "cancelled" })
    });
    assert.equal(cancelOwn.status, 200);
    const cancelData = await cancelOwn.json();
    assert.equal(cancelData.item.status, "cancelled");
  } finally {
    await close();
  }
});

test("Admin login has full access to dashboard, queue lifecycle, and customers", async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin@queue.com", password: "admin123", portal: "admin" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const authHeaders = { Cookie: cookie };

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    const dashRes = await fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders });
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.equal(dash.counts.all, 6);
    assert.equal(dash.next.ticket, "A-102");

    // Admin cannot add appointments
    const createRes = await fetch(`${baseUrl}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ name: "Liam Parker", service: "Card Replacement", appointment: "11:15 AM" })
    });
    assert.equal(createRes.status, 403);

    const createQueueRes = await fetch(`${baseUrl}/api/queue`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ name: "Liam Parker", service: "Card Replacement", appointment: "11:15 AM" })
    });
    assert.equal(createQueueRes.status, 403);

    // Cannot start next customer while A-101 is still serving
    const serveBlocked = await fetch(`${baseUrl}/api/queue/serve-next`, { method: "POST", headers: authHeaders, body: "{}" });
    assert.equal(serveBlocked.status, 409);

    const directServeBlocked = await fetch(`${baseUrl}/api/queue/A-102/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ status: "serving" })
    });
    assert.equal(directServeBlocked.status, 409);

    // Complete A-101, then next customer A-102 can start service
    const completeActive = await fetch(`${baseUrl}/api/queue/A-101/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ status: "completed" })
    });
    assert.equal(completeActive.status, 200);

    const serveNext = await fetch(`${baseUrl}/api/queue/serve-next`, { method: "POST", headers: authHeaders, body: "{}" });
    assert.equal(serveNext.status, 200);
    const serveNextData = await serveNext.json();
    assert.equal(serveNextData.served.ticket, "A-102");

    // Blocked again until A-102 is completed
    const serveBlockedAgain = await fetch(`${baseUrl}/api/queue/serve-next`, { method: "POST", headers: authHeaders, body: "{}" });
    assert.equal(serveBlockedAgain.status, 409);

    const custCreate = await fetch(`${baseUrl}/api/customers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ name: "Maya Lin", email: "maya@example.com" })
    });
    assert.equal(custCreate.status, 201);

    // Create Admin directly from login screen
    const weakAdmin = await fetch(`${baseUrl}/api/auth/register-admin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "myadmin@example.com", password: "weak", displayName: "My Admin" })
    });
    assert.equal(weakAdmin.status, 400);

    const goodSetup = await fetch(`${baseUrl}/api/auth/register-admin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "myadmin@example.com", password: "MyPassword@123", displayName: "My Admin" })
    });
    assert.equal(goodSetup.status, 201);
    const setupData = await goodSetup.json();
    assert.equal(setupData.user.role, "Administrator");
    assert.equal(setupData.user.username, "myadmin@example.com");

    const adminCreateRes = await fetch(`${baseUrl}/api/admins`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ username: "secondadmin@example.com", password: "Secret@123", displayName: "Second Admin" })
    });
    assert.equal(adminCreateRes.status, 201);
    const createdAdmin = await adminCreateRes.json();

    const adminsList = await fetch(`${baseUrl}/api/admins`, { headers: authHeaders });
    assert.equal(adminsList.status, 200);
    const adminsData = await adminsList.json();
    assert.ok(adminsData.admins.some((a) => a.username === "secondadmin@example.com"));

    // Cannot delete self
    const selfDel = await fetch(`${baseUrl}/api/admins/1`, { method: "DELETE", headers: authHeaders });
    assert.equal(selfDel.status, 400);

    // Can delete another admin
    const otherDel = await fetch(`${baseUrl}/api/admins/${createdAdmin.admin.id}`, { method: "DELETE", headers: authHeaders });
    assert.equal(otherDel.status, 200);
  } finally {
    await close();
  }
});

test("Static security, /login route, favicon, and malformed JSON handling", async () => {
  const { baseUrl, close } = await startTestServer();
  try {
    const home = await fetch(`${baseUrl}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /text\/html/);

    const loginPage = await fetch(`${baseUrl}/login`);
    assert.equal(loginPage.status, 200);

    const adminPage = await fetch(`${baseUrl}/admin`);
    assert.equal(adminPage.status, 200);

    const fav = await fetch(`${baseUrl}/favicon.ico`);
    assert.equal(fav.status, 204);

    for (const blocked of ["/server.js", "/db.js", "/.env", "/schema.sql"]) {
      const res = await fetch(`${baseUrl}${blocked}`);
      assert.equal(res.status, 404);
    }

    const badJson = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not valid json"
    });
    assert.equal(badJson.status, 400);
  } finally {
    await close();
  }
});
