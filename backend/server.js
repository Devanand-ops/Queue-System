const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createDb } = require("./db");

function loadEnv() {
  const envPath = path.resolve(__dirname, "..", ".env");
  if (typeof process.loadEnvFile === "function" && fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon"
};

const SESSION_COOKIE = "queue_session";

function sendJson(response, status, payload, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(JSON.stringify(payload));
}

function parseCookies(request) {
  const header = request.headers.cookie || "";
  const cookies = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function isSecureRequest(request) {
  const proto = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return Boolean(request.socket?.encrypted || proto === "https");
}

function sessionCookieHeader(token, maxAgeSeconds = 604800, secure = false) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

function readJson(request) {
  if (request.body !== undefined && request.body !== null) {
    if (typeof request.body === "object" && !Buffer.isBuffer(request.body)) {
      return Promise.resolve(request.body);
    }
    try {
      const text = Buffer.isBuffer(request.body) ? request.body.toString("utf8") : String(request.body);
      return Promise.resolve(text.trim() ? JSON.parse(text) : {});
    } catch {
      return Promise.reject(Object.assign(new Error("Invalid JSON payload"), { statusCode: 400 }));
    }
  }

  return new Promise((resolve, reject) => {
    let body = "";
    let settled = false;

    request.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    request.on("data", (chunk) => {
      if (settled) return;
      body += chunk;
      if (body.length > 1_000_000) {
        settled = true;
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        request.destroy();
      }
    });

    request.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolve(body.trim() ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON payload"), { statusCode: 400 }));
      }
    });
  });
}

function resolveDefaultPublicDir() {
  const distDir = path.resolve(__dirname, "..", "dist");
  if (process.env.NODE_ENV === "production" && fs.existsSync(path.join(distDir, "index.html"))) {
    return distDir;
  }
  return path.resolve(__dirname, "..", "frontend");
}

function createRequestHandler(db, publicDir = resolveDefaultPublicDir()) {
  const sseClients = new Set();

  function broadcast(type) {
    const payload = `event: update\ndata: ${JSON.stringify({ type, timestamp: Date.now() })}\n\n`;
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(payload);
      }
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(": ping\n\n");
      }
    }
  }, 25000);
  heartbeat.unref();

  async function handleApi(request, response, url) {
    const { pathname, searchParams } = url;

    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      response.end();
      return;
    }

    if (request.method === "GET" && pathname === "/api/health") {
      try {
        await db.ping();
        return sendJson(response, 200, {
          status: "ok",
          database: "mysql",
          timestamp: new Date().toISOString()
        });
      } catch (err) {
        return sendJson(response, 503, {
          status: "error",
          database: "disconnected",
          error: err.message
        });
      }
    }

    if (request.method === "GET" && pathname === "/api/auth/me") {
      const cookies = parseCookies(request);
      const user = await db.getSessionUser(cookies[SESSION_COOKIE]);
      if (!user) {
        return sendJson(response, 401, { authenticated: false, error: "Not signed in" });
      }
      return sendJson(response, 200, { authenticated: true, user });
    }

    if (request.method === "POST" && pathname === "/api/auth/login") {
      const body = await readJson(request);
      const user = await db.authenticateUser(body.username, body.password);
      const admin = user.role === "Administrator" || user.role === "Admin";
      if (body.portal === "admin" && !admin) {
        return sendJson(response, 403, { error: "This account is a User account. Switch to User login." });
      }
      const token = await db.createSession(user.id);
      return sendJson(
        response,
        200,
        { authenticated: true, user },
        { "Set-Cookie": sessionCookieHeader(token, 604800, isSecureRequest(request)) }
      );
    }

    if (request.method === "POST" && pathname === "/api/auth/register") {
      const body = await readJson(request);
      const user = await db.registerUser(body);
      const token = await db.createSession(user.id);
      return sendJson(
        response,
        201,
        { authenticated: true, user },
        { "Set-Cookie": sessionCookieHeader(token, 604800, isSecureRequest(request)) }
      );
    }

    if (request.method === "POST" && pathname === "/api/auth/register-admin") {
      const body = await readJson(request);
      const user = await db.createAdminAccount(body);
      const token = await db.createSession(user.id);
      return sendJson(
        response,
        201,
        { authenticated: true, user },
        { "Set-Cookie": sessionCookieHeader(token, 604800, isSecureRequest(request)) }
      );
    }

    if (request.method === "POST" && pathname === "/api/auth/logout") {
      const cookies = parseCookies(request);
      await db.deleteSession(cookies[SESSION_COOKIE]);
      return sendJson(
        response,
        200,
        { authenticated: false },
        { "Set-Cookie": sessionCookieHeader("", 0, isSecureRequest(request)) }
      );
    }

    const cookies = parseCookies(request);
    const currentUser = await db.getSessionUser(cookies[SESSION_COOKIE]);
    if (!currentUser) {
      return sendJson(response, 401, { error: "Authentication required" });
    }

    const admin = currentUser.role === "Administrator" || currentUser.role === "Admin";

    if (request.method === "GET" && pathname === "/api/events") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: process.env.VERCEL ? "close" : "keep-alive"
      });
      response.write(`retry: 8000\nevent: connected\ndata: ${JSON.stringify({ timestamp: Date.now() })}\n\n`);
      if (process.env.VERCEL) {
        response.end();
        return;
      }
      sseClients.add(response);
      request.on("close", () => {
        sseClients.delete(response);
      });
      return;
    }

    if (request.method === "GET" && pathname === "/api/dashboard") {
      const data = admin
        ? await db.getDashboardData()
        : await db.getUserDashboardData(currentUser);
      return sendJson(response, 200, data);
    }

    if (request.method === "POST" && pathname === "/api/appointments") {
      if (admin) {
        return sendJson(response, 403, { error: "Only user accounts can book appointments" });
      }
      const body = await readJson(request);
      if (!body.name) {
        body.name = currentUser.displayName || currentUser.username;
      }
      const item = await db.createQueueItem(body, currentUser.id);
      broadcast("queue_updated");
      const dashboard = await db.getUserDashboardData(currentUser);
      return sendJson(response, 201, { item, ...dashboard });
    }

    const statusMatch = pathname.match(/^\/api\/queue\/([^/]+)\/status$/);
    if (request.method === "PATCH" && statusMatch) {
      const body = await readJson(request);
      const ticket = decodeURIComponent(statusMatch[1]);
      if (!admin) {
        if (body.status !== "cancelled") {
          return sendJson(response, 403, { error: "Admin access required" });
        }
        const item = await db.cancelOwnTicket(ticket, currentUser.id);
        broadcast("queue_updated");
        const dashboard = await db.getUserDashboardData(currentUser);
        return sendJson(response, 200, { item, ...dashboard });
      }
      const item = await db.updateQueueStatus(ticket, body.status);
      broadcast("queue_updated");
      const dashboard = await db.getDashboardData();
      return sendJson(response, 200, { item, ...dashboard });
    }

    if (!admin) {
      return sendJson(response, 403, { error: "Admin access required" });
    }

    if (request.method === "GET" && pathname === "/api/queue") {
      const queue = await db.listQueue({
        status: searchParams.get("status") || "all",
        service: searchParams.get("service") || "all",
        search: searchParams.get("search") || ""
      });
      const dashboard = await db.getDashboardData();
      return sendJson(response, 200, { ...dashboard, queue });
    }

    if (request.method === "POST" && pathname === "/api/queue") {
      return sendJson(response, 403, { error: "Only user accounts can book appointments" });
    }

    if (request.method === "POST" && pathname === "/api/queue/serve-next") {
      await readJson(request);
      const served = await db.serveNextCustomer();
      broadcast("queue_updated");
      const dashboard = await db.getDashboardData();
      return sendJson(response, 200, { served, ...dashboard });
    }

    const ticketMatch = pathname.match(/^\/api\/queue\/([^/]+)$/);
    if (ticketMatch && request.method === "PATCH") {
      const body = await readJson(request);
      const item = await db.updateQueueItem(decodeURIComponent(ticketMatch[1]), body);
      broadcast("queue_updated");
      const dashboard = await db.getDashboardData();
      return sendJson(response, 200, { item, ...dashboard });
    }

    if (ticketMatch && request.method === "DELETE") {
      const deleted = await db.deleteQueueItem(decodeURIComponent(ticketMatch[1]));
      broadcast("queue_updated");
      const dashboard = await db.getDashboardData();
      return sendJson(response, 200, { ...deleted, ...dashboard });
    }

    if (request.method === "GET" && pathname === "/api/customers") {
      const search = searchParams.get("search") || "";
      return sendJson(response, 200, { customers: await db.listCustomers(search) });
    }

    if (request.method === "POST" && pathname === "/api/customers") {
      const body = await readJson(request);
      const customer = await db.createCustomer(body);
      broadcast("customers_updated");
      return sendJson(response, 201, { customer });
    }

    const customerMatch = pathname.match(/^\/api\/customers\/(\d+)$/);
    if (customerMatch && request.method === "PATCH") {
      const body = await readJson(request);
      const customer = await db.updateCustomer(customerMatch[1], body);
      broadcast("customers_updated");
      return sendJson(response, 200, { customer });
    }

    if (customerMatch && request.method === "DELETE") {
      const result = await db.deleteCustomer(customerMatch[1]);
      broadcast("customers_updated");
      return sendJson(response, 200, result);
    }

    if (request.method === "GET" && pathname === "/api/activities") {
      return sendJson(response, 200, { activities: await db.listActivities() });
    }

    if (request.method === "GET" && pathname === "/api/notifications") {
      const notifications = await db.listNotifications();
      const unreadNotifications = notifications.filter((n) => !n.read).length;
      return sendJson(response, 200, { notifications, unreadNotifications });
    }

    if (request.method === "POST" && pathname === "/api/notifications/read") {
      const notifications = await db.markNotificationsRead();
      broadcast("notifications_updated");
      return sendJson(response, 200, { notifications, unreadNotifications: 0 });
    }

    if (request.method === "GET" && pathname === "/api/admins") {
      return sendJson(response, 200, { admins: await db.listAdmins() });
    }

    if (request.method === "POST" && pathname === "/api/admins") {
      const body = await readJson(request);
      const account = await db.createAdminAccount(body);
      return sendJson(response, 201, { admin: account });
    }

    const adminMatch = pathname.match(/^\/api\/admins\/(\d+)$/);
    if (adminMatch && request.method === "DELETE") {
      const result = await db.deleteAdminAccount(adminMatch[1], currentUser.id);
      return sendJson(response, 200, result);
    }

    return sendJson(response, 404, { error: "API endpoint not found" });
  }

  async function handleRequest(request, response) {
    let url;
    try {
      url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    } catch {
      return sendJson(response, 400, { error: "Malformed request URL" });
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        await handleApi(request, response, url);
      } catch (error) {
        const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
        if (!response.headersSent) {
          sendJson(response, status, { error: error.message || "Internal server error" });
        }
      }
      return;
    }

    if (url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }

    const requestedPath = (url.pathname === "/" || url.pathname === "/login" || url.pathname === "/admin")
      ? "index.html"
      : url.pathname.replace(/^\/+/, "");
    const resolvedPublicDir = path.resolve(publicDir);
    const filePath = path.resolve(resolvedPublicDir, requestedPath);
    const relative = path.relative(resolvedPublicDir, filePath);

    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Forbidden");
      return;
    }

    const baseName = path.basename(filePath);
    if (
      [".env", ".env.example", ".gitignore", "schema.sql", "server.js", "db.js", "package.json", "package-lock.json", "vite.config.js"].includes(baseName) ||
      relative.startsWith("data" + path.sep) ||
      relative.startsWith("tests" + path.sep)
    ) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    fs.readFile(filePath, (error, data) => {
      if (error) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }
      const extension = path.extname(filePath).toLowerCase();
      const isHashedAsset = relative.startsWith("assets" + path.sep) || relative.startsWith("assets/");
      response.writeHead(200, {
        "Content-Type": CONTENT_TYPES[extension] || "application/octet-stream",
        "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-store"
      });
      response.end(data);
    });
  }

  function close() {
    clearInterval(heartbeat);
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
  }

  return { handleRequest, close };
}

function createApp(db, publicDir = resolveDefaultPublicDir()) {
  const { handleRequest, close } = createRequestHandler(db, publicDir);
  const server = http.createServer(handleRequest);
  server.on("close", close);
  return server;
}

async function start() {
  const explicitPort = Boolean(process.env.PORT);
  loadEnv();
  const startPort = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "0.0.0.0";

  let db;
  try {
    db = await createDb();
  } catch (error) {
    console.error(`Failed to connect to MySQL (${error.code || error.message}).`);
    console.error("Verify MySQL is running and check MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE in .env.");
    process.exit(1);
  }

  const server = createApp(db);
  let currentPort = startPort;
  const maxRetries = explicitPort ? 0 : 10;
  let retries = 0;

  server.on("error", async (error) => {
    if (error.code === "EADDRINUSE" && retries < maxRetries) {
      retries += 1;
      const nextPort = currentPort + 1;
      console.warn(`Port ${currentPort} is already in use; trying port ${nextPort}...`);
      currentPort = nextPort;
      server.listen(currentPort, host);
      return;
    }

    if (error.code === "EADDRINUSE") {
      console.error(`Error: port ${currentPort} on ${host} is already in use. Stop the existing process or set PORT to a free port.`);
    } else {
      console.error(`Server error: ${error.message}`);
    }
    await db.close();
    process.exit(1);
  });

  server.listen(currentPort, host, () => {
    console.log(`Queue backend connected to MySQL and running at http://${host}:${currentPort}`);
  });

  const shutdown = () => {
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  start();
}

module.exports = { createApp, createRequestHandler };
