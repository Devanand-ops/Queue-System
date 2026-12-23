const { createDb } = require("../backend/db");
const { createRequestHandler } = require("../backend/server");

let dbPromise = null;
let handler = null;

function isDatabaseConfigured() {
  return Boolean(process.env.DATABASE_URL || process.env.MYSQL_HOST);
}

async function getHandler() {
  if (!handler) {
    if (!dbPromise) {
      dbPromise = createDb({ connectionLimit: 3 }).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    const db = await dbPromise;
    handler = createRequestHandler(db);
  }
  return handler;
}

module.exports = async (req, res) => {
  if (!isDatabaseConfigured()) {
    res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        status: "error",
        database: "not_configured",
        error: "MySQL is not configured. Set DATABASE_URL (or MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE) in Vercel Environment Variables."
      })
    );
    return;
  }

  try {
    const appHandler = await getHandler();
    await appHandler.handleRequest(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          status: "error",
          database: "disconnected",
          error: err.message || "Database connection failed"
        })
      );
    }
  }
};
