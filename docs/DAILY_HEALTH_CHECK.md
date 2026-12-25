# Daily Backend & Platform Health Checkup

A lightweight, non-destructive daily checkup workflow for **NPC Tournaments** (`npc-tournament.onrender.com`) and **NPC Secure Backend** (`npc-secure-backend.onrender.com`).

## 1. Automated Checkup Command

Run locally (Node.js 18+):

```bash
npm run health:check
```

Optional environment overrides (never store secrets in frontend code):

```bash
NPC_FRONTEND_URL=https://npc-tournament.onrender.com \
NPC_BACKEND_URL=https://npc-secure-backend.onrender.com \
NPC_ADMIN_URL=https://npc-tournament.onrender.com/admin/ \
npm run health:check
```

### What `scripts/daily-health-check.js` Verifies
1. **Uptime & Cold-Start Latency:** Verifies HTTP `200` on the homepage, admin page, backend root (`/`), and `/health` (and `/api/health`) while flagging Render cold-starts (`> 3000ms`).
2. **Firestore Connectivity & Stuck-State Check:** The backend `/health` endpoint runs a read-only `db.collection('tournaments').limit(25).get()` check and reports `connected`, `latencyMs`, `activeCount`, and `stuckCount` (tournaments still marked upcoming/ongoing more than 24 hours past `endTime`).
3. **SSL/TLS Certificates:** Verifies HTTPS certificate authorization and days remaining for `npc-tournament.onrender.com` and `npc-secure-backend.onrender.com`.
4. **Community Link Check:** Verifies HTTP reachability for Discord, YouTube, Instagram, and WhatsApp links.
5. **Frontend Secret Guard:** Scans `public/` to ensure private keys, Firebase service-account JSON, and live payment secrets are never stored in frontend files.

## 2. Daily Render & Log Review Checklist

1. **Render Dashboard (`npc-secure-backend` & frontend web service):**
   - Inspect **Logs** for `[UTR Verification Error]`, `[QR ERROR]`, `[BLAST ERROR]`, `[CLEANUP ERROR]`, `CORS`, or unhandled promise rejections.
   - Verify no 5xx spikes on `/generate-qr`, `/verify-utr`, `/api/consent/record`, `/send-targeted`, or `/send-blast`.
2. **Environment Variables Check (Render Settings):**
   - Confirm `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` remain configured exclusively in Render environment variables—never in `public/`.
3. **Firebase Console Check:**
   - Confirm active tournaments render properly on `npc-tournament.onrender.com` without stuck `pending_verification` / `closed` states.
