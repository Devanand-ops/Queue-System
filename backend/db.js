const crypto = require("crypto");
const mysql = require("mysql2/promise");

const AVATARS = ["lilac", "peach", "mint", "blue-avatar", "rose", "sky"];
const VALID_STATUSES = new Set(["waiting", "serving", "completed", "cancelled"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isValidEmail(value) {
  const clean = String(value || "").trim();
  return clean.length <= 254 && EMAIL_REGEX.test(clean);
}

function validatePassword(password) {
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

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function getInitials(name) {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return "CU";
  return parts
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

function pickAvatar(seedText) {
  let hash = 0;
  for (let i = 0; i < seedText.length; i++) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return AVATARS[hash % AVATARS.length];
}

function formatClock(timestamp) {
  if (!timestamp) return "--:--";
  return new Date(Number(timestamp)).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatRelative(timestamp, now = Date.now()) {
  const diffMin = Math.max(0, Math.round((now - Number(timestamp)) / 60000));
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  return new Date(Number(timestamp)).toLocaleDateString();
}

function hydrateQueueRow(row, now = Date.now()) {
  const createdAt = Number(row.created_at);
  const startedAt = row.started_at ? Number(row.started_at) : null;
  const completedAt = row.completed_at ? Number(row.completed_at) : null;

  const wait = row.status === "waiting"
    ? Math.max(0, Math.round((now - createdAt) / 60000))
    : startedAt
      ? Math.max(0, Math.round((startedAt - createdAt) / 60000))
      : 0;

  let detail = `Wait ${wait} min`;
  if (row.status === "serving") {
    detail = `Started ${formatClock(startedAt || createdAt)}`;
  } else if (row.status === "completed") {
    detail = `Finished ${formatClock(completedAt || createdAt)}`;
  } else if (row.status === "cancelled") {
    detail = "Cancelled";
  }

  return {
    id: row.id,
    ticket: row.ticket,
    customerId: row.customer_id,
    createdByUserId: row.created_by_user_id || null,
    name: row.name,
    service: row.service,
    status: row.status,
    appointment: row.appointment_time,
    notes: row.notes,
    avatar: row.avatar,
    initials: row.initials,
    wait,
    detail,
    createdAt,
    startedAt,
    completedAt
  };
}

function resolveMysqlConfig(overrides = {}) {
  const useSsl = String(overrides.ssl ?? process.env.MYSQL_SSL ?? "false").toLowerCase() === "true";
  const ssl = useSsl
    ? { rejectUnauthorized: String(process.env.MYSQL_SSL_REJECT_UNAUTHORIZED ?? "true").toLowerCase() !== "false" }
    : undefined;

  const url = overrides.url || process.env.DATABASE_URL;
  if (url) {
    return { uri: url, ssl };
  }

  const host = overrides.host || process.env.MYSQL_HOST || "127.0.0.1";
  const port = Number(overrides.port || process.env.MYSQL_PORT || 3306);
  const user = overrides.user || process.env.MYSQL_USER || "root";
  const password = overrides.password !== undefined ? overrides.password : (process.env.MYSQL_PASSWORD || "");
  const database = overrides.database || process.env.MYSQL_DATABASE || "queue_system";

  if (!/^[a-zA-Z0-9_]+$/.test(database)) {
    throw new Error("MYSQL_DATABASE must contain only letters, numbers, and underscores");
  }

  return { host, port, user, password, database, ssl };
}

async function ensureSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS customers (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(64) NOT NULL DEFAULT '',
      email VARCHAR(255) NOT NULL DEFAULT '',
      notes TEXT NOT NULL,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS queue_items (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      ticket VARCHAR(32) NOT NULL UNIQUE,
      customer_id INT NULL,
      created_by_user_id INT NULL,
      name VARCHAR(255) NOT NULL,
      service VARCHAR(255) NOT NULL,
      status ENUM('waiting', 'serving', 'completed', 'cancelled') NOT NULL DEFAULT 'waiting',
      appointment_time VARCHAR(64) NOT NULL DEFAULT 'Now',
      notes TEXT NOT NULL,
      avatar VARCHAR(64) NOT NULL,
      initials VARCHAR(16) NOT NULL,
      created_at BIGINT NOT NULL,
      started_at BIGINT NULL,
      completed_at BIGINT NULL,
      CONSTRAINT fk_queue_customer
        FOREIGN KEY (customer_id) REFERENCES customers(id)
        ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [colRows] = await pool.query(
    `SELECT COUNT(*) AS count
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'queue_items'
       AND COLUMN_NAME = 'created_by_user_id'`
  );
  if (colRows[0].count === 0) {
    await pool.query("ALTER TABLE queue_items ADD COLUMN created_by_user_id INT NULL AFTER customer_id");
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS activities (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      icon ENUM('check', 'serve', 'plus', 'edit', 'trash') NOT NULL,
      title VARCHAR(255) NOT NULL,
      detail VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      message VARCHAR(500) NOT NULL,
      is_read TINYINT(1) NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(255) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      display_name VARCHAR(255) NOT NULL,
      role VARCHAR(64) NOT NULL DEFAULT 'Administrator',
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query("ALTER TABLE users MODIFY COLUMN username VARCHAR(255) NOT NULL");

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash VARCHAR(64) NOT NULL PRIMARY KEY,
      user_id INT NOT NULL,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      CONSTRAINT fk_session_user
        FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function seedIfEmpty(pool) {
  const [countRows] = await pool.query("SELECT COUNT(*) AS count FROM queue_items");
  if (countRows[0].count > 0) return;

  const now = Date.now();
  const min = 60 * 1000;

  const defaultSettings = {
    businessName: "Queue",
    adminName: "Alex Morgan",
    adminRole: "Administrator",
    targetWaitMinutes: "15",
    deskLabel: "Counter 1",
    autoNotify: "true"
  };

  for (const [key, value] of Object.entries(defaultSettings)) {
    await pool.query(
      "INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)",
      [key, value]
    );
  }

  const seedCustomers = [
    ["Sarah Wilson", "(555) 201-4410", "sarah.wilson@example.com", "Preferred morning slot"],
    ["James Miller", "(555) 318-9921", "james.miller@example.com", "Brought ID documents"],
    ["Emma Chen", "(555) 482-1044", "emma.chen@example.com", "New personal checking"],
    ["Robert Brown", "(555) 574-8820", "robert.brown@example.com", "Small business loan inquiry"],
    ["Olivia Davis", "(555) 693-1129", "olivia.davis@example.com", "Damaged debit card"],
    ["Daniel Harris", "(555) 740-3305", "daniel.harris@example.com", "Follow-up consultation"]
  ];

  const customerIds = [];
  for (let idx = 0; idx < seedCustomers.length; idx++) {
    const [name, phone, email, notes] = seedCustomers[idx];
    const [res] = await pool.query(
      "INSERT INTO customers (name, phone, email, notes, created_at) VALUES (?, ?, ?, ?, ?)",
      [name, phone, email, notes, now - (120 - idx * 10) * min]
    );
    customerIds.push(res.insertId);
  }

  const seedQueue = [
    ["A-101", customerIds[0], "Sarah Wilson", "General Consultation", "serving", "10:32 AM", "Desk 1 consultation", "lilac", "SW", now - 25 * min, now - 14 * min, null],
    ["A-102", customerIds[1], "James Miller", "Document Verification", "waiting", "10:45 AM", "Passport & address proof", "peach", "JM", now - 16 * min, null, null],
    ["A-103", customerIds[2], "Emma Chen", "Account Opening", "waiting", "10:50 AM", "Checking & savings bundle", "mint", "EC", now - 12 * min, null, null],
    ["A-104", customerIds[3], "Robert Brown", "Loan Application", "waiting", "10:41 AM", "Mortgage pre-approval", "blue-avatar", "RB", now - 19 * min, null, null],
    ["A-105", customerIds[4], "Olivia Davis", "Card Replacement", "waiting", "10:55 AM", "Express replacement card", "rose", "OD", now - 8 * min, null, null],
    ["A-098", customerIds[5], "Daniel Harris", "General Consultation", "completed", "10:28 AM", "Completed review", "sky", "DH", now - 38 * min, now - 28 * min, now - 2 * min]
  ];

  for (const row of seedQueue) {
    await pool.query(
      `INSERT INTO queue_items (
        ticket, customer_id, name, service, status, appointment_time, notes, avatar, initials, created_at, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row
    );
  }

  await pool.query("INSERT INTO activities (icon, title, detail, created_at) VALUES (?, ?, ?, ?)", [
    "check",
    "Daniel Harris completed",
    "Ticket A-098",
    now - 2 * min
  ]);
  await pool.query("INSERT INTO activities (icon, title, detail, created_at) VALUES (?, ?, ?, ?)", [
    "serve",
    "Robert Brown started service",
    "Ticket A-104",
    now - 8 * min
  ]);
  await pool.query("INSERT INTO activities (icon, title, detail, created_at) VALUES (?, ?, ?, ?)", [
    "plus",
    "Olivia Davis joined",
    "Ticket A-105",
    now - 12 * min
  ]);

  await pool.query(
    "INSERT INTO notifications (title, message, is_read, created_at) VALUES (?, ?, 0, ?)",
    ["Queue active", "3 customers are currently waiting in the queue.", now - 5 * min]
  );
  await pool.query(
    "INSERT INTO notifications (title, message, is_read, created_at) VALUES (?, ?, 0, ?)",
    ["Ticket A-098 completed", "Daniel Harris completed General Consultation.", now - 2 * min]
  );
}

function createMysqlRepository(pool) {
  async function logActivity(icon, title, detail) {
    await pool.query(
      "INSERT INTO activities (icon, title, detail, created_at) VALUES (?, ?, ?, ?)",
      [icon, title, detail, Date.now()]
    );
  }

  async function addNotification(title, message) {
    await pool.query(
      "INSERT INTO notifications (title, message, is_read, created_at) VALUES (?, ?, 0, ?)",
      [title, message, Date.now()]
    );
  }

  async function getSettings() {
    const [rows] = await pool.query("SELECT setting_key, setting_value FROM settings");
    const result = {};
    for (const row of rows) {
      result[row.setting_key] = row.setting_value;
    }
    return result;
  }

  async function updateSettings(patch) {
    const allowedKeys = ["businessName", "adminName", "adminRole", "targetWaitMinutes", "deskLabel", "autoNotify"];
    for (const key of allowedKeys) {
      if (patch[key] !== undefined) {
        await pool.query(
          `INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)
           ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
          [key, String(patch[key]).trim()]
        );
      }
    }
    return getSettings();
  }

  async function nextTicketCode() {
    const [rows] = await pool.query("SELECT ticket FROM queue_items WHERE ticket LIKE 'A-%'");
    let maxNum = 105;
    for (const row of rows) {
      const num = Number.parseInt(row.ticket.slice(2), 10);
      if (Number.isFinite(num) && num > maxNum) {
        maxNum = num;
      }
    }
    return `A-${maxNum + 1}`;
  }

  async function getDashboardData() {
    const now = Date.now();
    const [rawQueue] = await pool.query(`
      SELECT * FROM queue_items
      WHERE status != 'cancelled'
      ORDER BY CASE status WHEN 'serving' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END, created_at ASC, id ASC
    `);

    const queue = rawQueue.map((row) => hydrateQueueRow(row, now));
    const waitingItems = queue.filter((item) => item.status === "waiting");
    const servingItems = queue.filter((item) => item.status === "serving");
    const completedItems = queue.filter((item) => item.status === "completed");

    const averageWait = waitingItems.length
      ? Math.round(waitingItems.reduce((sum, item) => sum + item.wait, 0) / waitingItems.length)
      : 0;

    const completion = queue.length
      ? Math.round((completedItems.length / queue.length) * 100)
      : 0;

    const [rawActivities] = await pool.query(
      "SELECT * FROM activities ORDER BY created_at DESC, id DESC LIMIT 5"
    );
    const activities = rawActivities.map((act) => ({
      id: act.id,
      icon: act.icon,
      title: act.title,
      detail: `${act.detail} · ${formatRelative(act.created_at, now)}`,
      createdAt: Number(act.created_at)
    }));

    const [unreadRows] = await pool.query("SELECT COUNT(*) AS count FROM notifications WHERE is_read = 0");
    const settings = await getSettings();

    return {
      stats: {
        waiting: waitingItems.length,
        serving: servingItems.length,
        averageWait,
        served: completedItems.length,
        completion
      },
      counts: {
        all: queue.length,
        waiting: waitingItems.length,
        serving: servingItems.length,
        completed: completedItems.length
      },
      queue,
      next: waitingItems[0] || null,
      servingItem: servingItems[0] || null,
      activities,
      unreadNotifications: unreadRows[0].count,
      settings
    };
  }

  async function listQueue({ status, search, service } = {}) {
    const now = Date.now();
    const conditions = [];
    const params = [];

    if (status && status !== "all") {
      conditions.push("status = ?");
      params.push(status);
    }
    if (service && service !== "all") {
      conditions.push("service = ?");
      params.push(service);
    }
    if (search && search.trim()) {
      const pattern = `%${search.trim()}%`;
      conditions.push("(name LIKE ? OR ticket LIKE ? OR service LIKE ?)");
      params.push(pattern, pattern, pattern);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const [rows] = await pool.query(
      `SELECT * FROM queue_items ${where} ORDER BY created_at DESC, id DESC`,
      params
    );
    return rows.map((row) => hydrateQueueRow(row, now));
  }

  async function createQueueItem(payload, createdByUserId = null) {
    const name = String(payload.name || "").trim();
    const service = String(payload.service || "").trim();
    if (!name || !service) {
      throw Object.assign(new Error("Name and service are required"), { statusCode: 400 });
    }

    const now = Date.now();
    const appointment = String(payload.appointment || "Now").trim() || "Now";
    const notes = String(payload.notes || "").trim();
    const phone = String(payload.phone || "").trim();
    const email = String(payload.email || "").trim();

    let customerId = payload.customerId ? Number(payload.customerId) : null;
    if (!customerId) {
      const [existing] = await pool.query(
        "SELECT id FROM customers WHERE LOWER(name) = LOWER(?) LIMIT 1",
        [name]
      );
      if (existing.length) {
        customerId = existing[0].id;
      } else {
        const [created] = await pool.query(
          "INSERT INTO customers (name, phone, email, notes, created_at) VALUES (?, ?, ?, ?, ?)",
          [name, phone, email, notes, now]
        );
        customerId = created.insertId;
      }
    }

    const ticket = await nextTicketCode();
    const avatar = pickAvatar(name + ticket);
    const initials = getInitials(name);

    await pool.query(
      `INSERT INTO queue_items (
        ticket, customer_id, created_by_user_id, name, service, status, appointment_time, notes, avatar, initials, created_at
      ) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
      [ticket, customerId, createdByUserId, name, service, appointment, notes, avatar, initials, now]
    );

    await logActivity("plus", `${name} joined`, `Ticket ${ticket}`);
    await addNotification(`New ticket ${ticket}`, `${name} joined for ${service}.`);

    const [createdRows] = await pool.query("SELECT * FROM queue_items WHERE ticket = ?", [ticket]);
    return hydrateQueueRow(createdRows[0], now);
  }

  async function getUserDashboardData(user) {
    const now = Date.now();
    const [allRows] = await pool.query(`
      SELECT * FROM queue_items
      WHERE status != 'cancelled'
      ORDER BY created_at ASC, id ASC
    `);
    const hydratedAll = allRows.map((row) => hydrateQueueRow(row, now));
    const waitingQueue = hydratedAll.filter((item) => item.status === "waiting");
    const averageWait = waitingQueue.length
      ? Math.round(waitingQueue.reduce((sum, item) => sum + item.wait, 0) / waitingQueue.length)
      : 0;

    const [myRows] = await pool.query(
      "SELECT * FROM queue_items WHERE created_by_user_id = ? ORDER BY created_at DESC, id DESC",
      [user.id]
    );
    const myAppointments = myRows.map((row) => {
      const item = hydrateQueueRow(row, now);
      const waitIdx = waitingQueue.findIndex((w) => w.ticket === item.ticket);
      return {
        ...item,
        positionInQueue: waitIdx >= 0 ? waitIdx + 1 : null
      };
    });

    const settings = await getSettings();
    return {
      userPortal: true,
      stats: {
        waiting: waitingQueue.length,
        averageWait,
        myTotal: myAppointments.length,
        myActive: myAppointments.filter((a) => a.status === "waiting" || a.status === "serving").length
      },
      myAppointments,
      settings: {
        businessName: settings.businessName || "Queue",
        deskLabel: settings.deskLabel || "Counter 1",
        targetWaitMinutes: settings.targetWaitMinutes || "15"
      }
    };
  }

  async function cancelOwnTicket(ticketParam, userId) {
    const ticket = String(ticketParam || "").trim().toUpperCase();
    const [rows] = await pool.query("SELECT * FROM queue_items WHERE UPPER(ticket) = ?", [ticket]);
    if (!rows.length) {
      throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
    }
    const row = rows[0];
    if (Number(row.created_by_user_id) !== Number(userId)) {
      throw Object.assign(new Error("You can only cancel your own appointment"), { statusCode: 403 });
    }
    if (row.status !== "waiting") {
      throw Object.assign(new Error("Only waiting appointments can be cancelled"), { statusCode: 409 });
    }
    return updateQueueStatus(ticket, "cancelled");
  }

  async function serveNextCustomer() {
    const now = Date.now();
    const conn = await pool.getConnection();
    let targetRow;

    try {
      await conn.beginTransaction();
      const [activeRows] = await conn.query(
        "SELECT ticket, name FROM queue_items WHERE status = 'serving' ORDER BY started_at ASC, id ASC LIMIT 1 FOR UPDATE"
      );
      if (activeRows.length) {
        const active = activeRows[0];
        await conn.rollback();
        throw Object.assign(
          new Error(`Complete current service (${active.ticket} · ${active.name}) before starting the next customer`),
          { statusCode: 409 }
        );
      }

      const [rows] = await conn.query(
        "SELECT * FROM queue_items WHERE status = 'waiting' ORDER BY created_at ASC, id ASC LIMIT 1 FOR UPDATE"
      );
      if (!rows.length) {
        await conn.rollback();
        throw Object.assign(new Error("There are no waiting customers"), { statusCode: 409 });
      }
      targetRow = rows[0];
      await conn.query(
        "UPDATE queue_items SET status = 'serving', started_at = ? WHERE id = ?",
        [now, targetRow.id]
      );
      await conn.commit();
    } catch (error) {
      try {
        await conn.rollback();
      } catch {}
      throw error;
    } finally {
      conn.release();
    }

    await logActivity("serve", `${targetRow.name} started service`, `Ticket ${targetRow.ticket}`);
    await addNotification(`Now serving ${targetRow.ticket}`, `${targetRow.name} is now in service.`);

    const [updatedRows] = await pool.query("SELECT * FROM queue_items WHERE id = ?", [targetRow.id]);
    return hydrateQueueRow(updatedRows[0], now);
  }

  async function updateQueueStatus(ticketParam, status) {
    const ticket = String(ticketParam || "").trim().toUpperCase();
    if (!VALID_STATUSES.has(status)) {
      throw Object.assign(new Error("Invalid status"), { statusCode: 400 });
    }

    const now = Date.now();
    let row;

    if (status === "serving") {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [rows] = await conn.query(
          "SELECT * FROM queue_items WHERE UPPER(ticket) = ? FOR UPDATE",
          [ticket]
        );
        if (!rows.length) {
          await conn.rollback();
          throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
        }
        row = rows[0];
        if (row.status !== "serving") {
          const [activeRows] = await conn.query(
            "SELECT ticket, name FROM queue_items WHERE status = 'serving' AND id != ? LIMIT 1 FOR UPDATE",
            [row.id]
          );
          if (activeRows.length) {
            const active = activeRows[0];
            await conn.rollback();
            throw Object.assign(
              new Error(`Complete current service (${active.ticket} · ${active.name}) before starting another customer`),
              { statusCode: 409 }
            );
          }
          await conn.query(
            "UPDATE queue_items SET status = 'serving', started_at = COALESCE(started_at, ?), completed_at = NULL WHERE id = ?",
            [now, row.id]
          );
        }
        await conn.commit();
      } catch (error) {
        try {
          await conn.rollback();
        } catch {}
        throw error;
      } finally {
        conn.release();
      }
      if (row.status !== "serving") {
        await logActivity("serve", `${row.name} started service`, `Ticket ${row.ticket}`);
      }
    } else {
      const [rows] = await pool.query("SELECT * FROM queue_items WHERE UPPER(ticket) = ?", [ticket]);
      if (!rows.length) {
        throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
      }
      row = rows[0];

      if (status === "completed") {
        await pool.query(
          "UPDATE queue_items SET status = 'completed', started_at = COALESCE(started_at, ?), completed_at = ? WHERE id = ?",
          [now, now, row.id]
        );
        await logActivity("check", `${row.name} completed`, `Ticket ${row.ticket}`);
        await addNotification(`Completed ${row.ticket}`, `${row.name} finished ${row.service}.`);
      } else if (status === "waiting") {
        await pool.query(
          "UPDATE queue_items SET status = 'waiting', started_at = NULL, completed_at = NULL WHERE id = ?",
          [row.id]
        );
        await logActivity("edit", `${row.name} returned to queue`, `Ticket ${row.ticket}`);
      } else if (status === "cancelled") {
        await pool.query("UPDATE queue_items SET status = 'cancelled' WHERE id = ?", [row.id]);
        await logActivity("trash", `${row.name} cancelled`, `Ticket ${row.ticket}`);
      }
    }

    const [updatedRows] = await pool.query("SELECT * FROM queue_items WHERE id = ?", [row.id]);
    return hydrateQueueRow(updatedRows[0], now);
  }

  async function updateQueueItem(ticketParam, patch) {
    const ticket = String(ticketParam || "").trim().toUpperCase();
    const [rows] = await pool.query("SELECT * FROM queue_items WHERE UPPER(ticket) = ?", [ticket]);
    if (!rows.length) {
      throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
    }
    const row = rows[0];

    const name = patch.name !== undefined ? String(patch.name).trim() : row.name;
    const service = patch.service !== undefined ? String(patch.service).trim() : row.service;
    const appointment = patch.appointment !== undefined ? String(patch.appointment).trim() : row.appointment_time;
    const notes = patch.notes !== undefined ? String(patch.notes).trim() : row.notes;

    if (!name || !service) {
      throw Object.assign(new Error("Name and service cannot be empty"), { statusCode: 400 });
    }

    await pool.query(
      `UPDATE queue_items
       SET name = ?, service = ?, appointment_time = ?, notes = ?, initials = ?
       WHERE id = ?`,
      [name, service, appointment || "Now", notes, getInitials(name), row.id]
    );

    await logActivity("edit", `${name} updated`, `Ticket ${row.ticket}`);

    if (patch.status && patch.status !== row.status) {
      return updateQueueStatus(row.ticket, patch.status);
    }

    const [updatedRows] = await pool.query("SELECT * FROM queue_items WHERE id = ?", [row.id]);
    return hydrateQueueRow(updatedRows[0]);
  }

  async function deleteQueueItem(ticketParam) {
    const ticket = String(ticketParam || "").trim().toUpperCase();
    const [rows] = await pool.query("SELECT * FROM queue_items WHERE UPPER(ticket) = ?", [ticket]);
    if (!rows.length) {
      throw Object.assign(new Error("Ticket not found"), { statusCode: 404 });
    }
    const row = rows[0];

    await pool.query("DELETE FROM queue_items WHERE id = ?", [row.id]);
    await logActivity("trash", `${row.name} removed`, `Ticket ${row.ticket}`);
    return { deleted: row.ticket };
  }

  async function listCustomers(search = "") {
    const trimmed = String(search || "").trim();
    const sql = `
      SELECT c.id, c.name, c.phone, c.email, c.notes, c.created_at,
        COUNT(q.id) AS visits_count,
        MAX(q.created_at) AS last_visit
      FROM customers c
      LEFT JOIN queue_items q ON q.customer_id = c.id
      ${trimmed ? "WHERE c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?" : ""}
      GROUP BY c.id, c.name, c.phone, c.email, c.notes, c.created_at
      ORDER BY c.created_at DESC, c.id DESC
    `;
    const params = trimmed ? [`%${trimmed}%`, `%${trimmed}%`, `%${trimmed}%`] : [];
    const [rows] = await pool.query(sql, params);

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      notes: row.notes,
      initials: getInitials(row.name),
      avatar: pickAvatar(row.name),
      visitsCount: Number(row.visits_count),
      lastVisit: row.last_visit ? Number(row.last_visit) : null,
      createdAt: Number(row.created_at)
    }));
  }

  async function createCustomer(payload) {
    const name = String(payload.name || "").trim();
    if (!name) {
      throw Object.assign(new Error("Customer name is required"), { statusCode: 400 });
    }
    const now = Date.now();
    const phone = String(payload.phone || "").trim();
    const email = String(payload.email || "").trim();
    const notes = String(payload.notes || "").trim();

    const [res] = await pool.query(
      "INSERT INTO customers (name, phone, email, notes, created_at) VALUES (?, ?, ?, ?, ?)",
      [name, phone, email, notes, now]
    );

    await logActivity("plus", `Customer ${name} added`, "Customer directory");
    const customers = await listCustomers();
    return customers.find((c) => c.id === res.insertId);
  }

  async function updateCustomer(idParam, payload) {
    const id = Number(idParam);
    const [rows] = await pool.query("SELECT * FROM customers WHERE id = ?", [id]);
    if (!rows.length) {
      throw Object.assign(new Error("Customer not found"), { statusCode: 404 });
    }
    const existing = rows[0];
    const name = payload.name !== undefined ? String(payload.name).trim() : existing.name;
    if (!name) {
      throw Object.assign(new Error("Customer name cannot be empty"), { statusCode: 400 });
    }
    const phone = payload.phone !== undefined ? String(payload.phone).trim() : existing.phone;
    const email = payload.email !== undefined ? String(payload.email).trim() : existing.email;
    const notes = payload.notes !== undefined ? String(payload.notes).trim() : existing.notes;

    await pool.query(
      "UPDATE customers SET name = ?, phone = ?, email = ?, notes = ? WHERE id = ?",
      [name, phone, email, notes, id]
    );
    const customers = await listCustomers();
    return customers.find((c) => c.id === id);
  }

  async function deleteCustomer(idParam) {
    const id = Number(idParam);
    const [rows] = await pool.query("SELECT * FROM customers WHERE id = ?", [id]);
    if (!rows.length) {
      throw Object.assign(new Error("Customer not found"), { statusCode: 404 });
    }
    await pool.query("DELETE FROM customers WHERE id = ?", [id]);
    return { deleted: id };
  }

  async function listActivities() {
    const now = Date.now();
    const [rows] = await pool.query("SELECT * FROM activities ORDER BY created_at DESC, id DESC LIMIT 50");
    return rows.map((act) => ({
      id: act.id,
      icon: act.icon,
      title: act.title,
      detail: `${act.detail} · ${formatRelative(act.created_at, now)}`,
      createdAt: Number(act.created_at)
    }));
  }

  async function listNotifications() {
    const now = Date.now();
    const [rows] = await pool.query("SELECT * FROM notifications ORDER BY created_at DESC, id DESC LIMIT 25");
    return rows.map((item) => ({
      id: item.id,
      title: item.title,
      message: item.message,
      read: Boolean(item.is_read),
      relativeTime: formatRelative(item.created_at, now),
      createdAt: Number(item.created_at)
    }));
  }

  async function markNotificationsRead() {
    await pool.query("UPDATE notifications SET is_read = 1 WHERE is_read = 0");
    return listNotifications();
  }

  async function authenticateUser(username, password) {
    const cleanEmail = String(username || "").trim().toLowerCase();
    const cleanPass = String(password || "");
    if (!cleanEmail || !cleanPass) {
      throw Object.assign(new Error("Email and password are required"), { statusCode: 400 });
    }
    if (!isValidEmail(cleanEmail)) {
      throw Object.assign(new Error("Please enter a valid email address"), { statusCode: 400 });
    }
    const [rows] = await pool.query("SELECT * FROM users WHERE LOWER(username) = ? LIMIT 1", [cleanEmail]);
    if (!rows.length || !verifyPassword(cleanPass, rows[0].password_hash)) {
      throw Object.assign(new Error("Invalid email or password"), { statusCode: 401 });
    }
    const user = rows[0];
    return {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      role: user.role
    };
  }

  async function createAccount({ username, password, displayName }, role = "User") {
    const cleanEmail = String(username || "").trim().toLowerCase();
    const cleanPass = String(password || "");
    const cleanName = String(displayName || "").trim() || cleanEmail.split("@")[0];

    if (!isValidEmail(cleanEmail)) {
      throw Object.assign(new Error("Please enter a valid email address"), { statusCode: 400 });
    }
    const passwordError = validatePassword(cleanPass);
    if (passwordError) {
      throw Object.assign(new Error(passwordError), { statusCode: 400 });
    }

    const [existing] = await pool.query("SELECT id FROM users WHERE LOWER(username) = ? LIMIT 1", [cleanEmail]);
    if (existing.length) {
      throw Object.assign(new Error("An account with this email already exists"), { statusCode: 409 });
    }

    const now = Date.now();
    const [res] = await pool.query(
      "INSERT INTO users (username, password_hash, display_name, role, created_at) VALUES (?, ?, ?, ?, ?)",
      [cleanEmail, hashPassword(cleanPass), cleanName, role, now]
    );
    return {
      id: res.insertId,
      username: cleanEmail,
      displayName: cleanName,
      role,
      createdAt: now
    };
  }

  async function registerUser(payload) {
    return createAccount(payload, "User");
  }

  async function createAdminAccount(payload) {
    const account = await createAccount(payload, "Administrator");
    await logActivity("plus", `Admin ${account.displayName} created`, account.username);
    return account;
  }

  async function listAdmins() {
    const [rows] = await pool.query(
      "SELECT id, username, display_name, role, created_at FROM users WHERE role IN ('Administrator', 'Admin') ORDER BY created_at ASC, id ASC"
    );
    return rows.map((row) => ({
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      createdAt: Number(row.created_at)
    }));
  }

  async function deleteAdminAccount(idParam, currentUserId) {
    const id = Number(idParam);
    if (id === Number(currentUserId)) {
      throw Object.assign(new Error("You cannot delete the currently signed-in admin account"), { statusCode: 400 });
    }
    const [admins] = await pool.query(
      "SELECT id, username FROM users WHERE role IN ('Administrator', 'Admin')"
    );
    const target = admins.find((a) => a.id === id);
    if (!target) {
      throw Object.assign(new Error("Admin account not found"), { statusCode: 404 });
    }
    if (admins.length <= 1) {
      throw Object.assign(new Error("At least one admin account must remain"), { statusCode: 409 });
    }
    await pool.query("DELETE FROM users WHERE id = ?", [id]);
    await logActivity("trash", `Admin removed`, target.username);
    return { deleted: id };
  }

  async function createSession(userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const now = Date.now();
    await pool.query("DELETE FROM sessions WHERE expires_at < ?", [now]);
    await pool.query(
      "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
      [hashSessionToken(token), userId, now + SESSION_TTL_MS, now]
    );
    return token;
  }

  async function getSessionUser(token) {
    if (!token) return null;
    const now = Date.now();
    const [rows] = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?
       LIMIT 1`,
      [hashSessionToken(token), now]
    );
    if (!rows.length) return null;
    return {
      id: rows[0].id,
      username: rows[0].username,
      displayName: rows[0].display_name,
      role: rows[0].role
    };
  }

  async function deleteSession(token) {
    if (!token) return;
    await pool.query("DELETE FROM sessions WHERE token_hash = ?", [hashSessionToken(token)]);
  }

  async function ping() {
    await pool.query("SELECT 1");
    return true;
  }

  async function close() {
    await pool.end();
  }

  return {
    pool,
    ping,
    close,
    authenticateUser,
    registerUser,
    createAdminAccount,
    listAdmins,
    deleteAdminAccount,
    createSession,
    getSessionUser,
    deleteSession,
    getDashboardData,
    getUserDashboardData,
    listQueue,
    createQueueItem,
    serveNextCustomer,
    updateQueueStatus,
    cancelOwnTicket,
    updateQueueItem,
    deleteQueueItem,
    listCustomers,
    createCustomer,
    updateCustomer,
    deleteCustomer,
    listActivities,
    listNotifications,
    markNotificationsRead,
    getSettings,
    updateSettings
  };
}

async function createDb(overrides = {}) {
  const cfg = resolveMysqlConfig(overrides);
  let pool;

  if (cfg.uri) {
    pool = mysql.createPool(cfg.ssl ? { uri: cfg.uri, ssl: cfg.ssl } : cfg.uri);
  } else {
    pool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      ...(cfg.ssl ? { ssl: cfg.ssl } : {}),
      waitForConnections: true,
      connectionLimit: Number(overrides.connectionLimit || 10)
    });

    try {
      await pool.query("SELECT 1");
    } catch (err) {
      if (err.code !== "ER_BAD_DB_ERROR") {
        await pool.end();
        throw err;
      }

      const bootstrapConn = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        ...(cfg.ssl ? { ssl: cfg.ssl } : {})
      });
      try {
        await bootstrapConn.query(
          `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
        );
      } finally {
        await bootstrapConn.end();
      }
    }
  }

  await ensureSchema(pool);
  await seedIfEmpty(pool);
  return createMysqlRepository(pool);
}

module.exports = {
  createDb,
  createMysqlRepository,
  hydrateQueueRow,
  getInitials,
  pickAvatar,
  hashPassword,
  verifyPassword,
  isValidEmail,
  validatePassword
};
