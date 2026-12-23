# Queue System

Full-stack Queue Management System with separate **Admin** and **User** portals, live SSE queue updates, and MySQL persistence.

## Project Structure
- `frontend/` — UI (`index.html`, `styles.css`, `script.js`)
- `backend/` — Node.js HTTP/SSE server (`server.js`), MySQL data layer (`db.js`), and SQL schema (`schema.sql`)
- `tests/` — API and security tests (`npm test`)

## Local Development
1. Copy `.env.example` to `.env` and set your MySQL credentials.
2. Install dependencies and start:
   ```bash
   npm install
   npm run dev
   ```
3. Open `http://127.0.0.1:3000`.

## Deploying to Production

### Option 1: Railway (Node.js + Managed MySQL)
1. Push this folder to a GitHub repository.
2. In Railway, create a **New Project** → **Deploy from GitHub repo**, then add a **MySQL** database service in the same project.
3. Set environment variables on the web service:
   - `NODE_ENV=production`
   - `HOST=0.0.0.0`
   - `DATABASE_URL=${{MySQL.MYSQL_URL}}`
4. Set **Build Command** to `npm install --include=dev && npm run build` and **Start Command** to `npm start`.
5. Generate a public domain in Railway networking settings and open it.

### Option 2: Render (with Managed MySQL e.g. Aiven / Railway / TiDB)
1. Push this repo to GitHub.
2. In Render, choose **New** → **Blueprint** (uses `render.yaml`) or **Web Service**:
   - **Build Command**: `npm install --include=dev && npm run build`
   - **Start Command**: `node backend/server.js`
   - **Health Check Path**: `/api/health`
3. Add environment variables: `NODE_ENV=production`, `HOST=0.0.0.0`, `DATABASE_URL=<your-mysql-uri>`, and `MYSQL_SSL=true` (if your MySQL host requires TLS).

### Option 3: Docker / VPS
```bash
docker build -t queue-system .
docker run -d -p 3000:3000 \
  -e NODE_ENV=production \
  -e DATABASE_URL="mysql://user:password@host:3306/queue_system" \
  queue-system
```
