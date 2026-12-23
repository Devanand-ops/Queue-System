# Queue System

Full-stack Queue Management System with separate **Admin** and **User** portals, live updates, and MySQL persistence.

## Project Structure
- `frontend/` — UI (`index.html`, `styles.css`, `script.js`)
- `backend/` — Node.js HTTP/SSE server (`server.js`), MySQL data layer (`db.js`), and SQL schema (`schema.sql`)
- `api/` — Vercel serverless entry point (`index.js`)
- `tests/` — API and security tests (`npm test`)

## Local Development
1. Copy `.env.example` to `.env` and set your MySQL credentials.
2. Install dependencies and start:
   ```bash
   npm install
   npm run dev
   ```
3. Open `http://127.0.0.1:3000`.

## Vercel Deployment
- `vercel.json` builds `frontend/` via Vite (`npm run build` → `dist/`) and routes `/api/*` to `api/index.js`.
- Set `DATABASE_URL` (and `MYSQL_SSL=true` if required by your MySQL provider) in Vercel Environment Variables, then deploy with `vercel deploy --prod`.
