#!/usr/bin/env node
/**
 * Non-destructive daily health checkup for NPC Tournaments & NPC Secure Backend.
 * Checks:
 *  1. Uptime, HTTP 200 & cold-start latency for frontend and backend (/ and /health)
 *  2. Firestore connectivity & tournament read summary via /health
 *  3. TLS/SSL certificate validity & expiration window
 *  4. Community social link reachability (Discord, YouTube, Instagram, WhatsApp)
 *  5. Frontend static safety scan (no private keys/tokens committed in public/)
 */

const fs = require('fs');
const path = require('path');
const tls = require('tls');

const FRONTEND_URL = process.env.NPC_FRONTEND_URL || 'https://npc-tournament.onrender.com';
const BACKEND_URL = process.env.NPC_BACKEND_URL || 'https://npc-secure-backend.onrender.com';
const ADMIN_URL = process.env.NPC_ADMIN_URL || 'https://npc-tournament.onrender.com/admin/';
const REQUEST_TIMEOUT_MS = Number(process.env.HEALTH_TIMEOUT_MS || 25000);

const SOCIAL_LINKS = [
  { name: 'Discord', url: 'https://discord.gg/y9bTnNVh3S' },
  { name: 'YouTube', url: 'https://www.youtube.com/@npcuniverseesp/streams' },
  { name: 'Instagram', url: 'https://www.instagram.com/npc_universe.esp/' },
  { name: 'WhatsApp', url: 'https://chat.whatsapp.com/L7cf0LCwP8qDNEtf6GVt2N' }
];

async function checkEndpoint(name, url) {
  const start = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'User-Agent': 'NPC-Tournaments-HealthCheck/1.0' }
    });
    const latencyMs = Date.now() - start;
    const contentType = res.headers.get('content-type') || '';
    let body = null;
    if (contentType.includes('application/json')) {
      body = await res.json().catch(() => null);
    }
    return {
      name,
      url,
      ok: res.status === 200,
      status: res.status,
      latencyMs,
      coldStartWarning: latencyMs > 3000,
      body
    };
  } catch (err) {
    return {
      name,
      url,
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      error: err.message
    };
  }
}

function checkTlsCert(hostname) {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: hostname, port: 443, servername: hostname, timeout: 10000 },
      () => {
        const cert = socket.getPeerCertificate();
        socket.end();
        if (!cert || !cert.valid_to) {
          return resolve({ hostname, ok: false, error: 'No certificate returned' });
        }
        const expiresAt = new Date(cert.valid_to);
        const daysRemaining = Math.floor((expiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
        resolve({
          hostname,
          ok: socket.authorized && daysRemaining > 0,
          authorized: socket.authorized,
          validTo: expiresAt.toISOString(),
          daysRemaining
        });
      }
    );
    socket.on('error', (err) => resolve({ hostname, ok: false, error: err.message }));
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ hostname, ok: false, error: 'TLS handshake timeout' });
    });
  });
}

function scanFrontendForSecrets() {
  const publicDir = path.resolve(__dirname, '..', 'public');
  const forbiddenPatterns = [
    /BEGIN PRIVATE KEY/,
    /FIREBASE_PRIVATE_KEY/,
    /rzp_live_[A-Za-z0-9]+/,
    /service_account/i
  ];
  const findings = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (/\.(html|js|css|json)$/i.test(entry.name)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        for (const pat of forbiddenPatterns) {
          if (pat.test(content)) {
            findings.push(`${path.relative(publicDir, fullPath)} matched ${pat}`);
          }
        }
      }
    }
  }

  if (fs.existsSync(publicDir)) walk(publicDir);
  return { ok: findings.length === 0, findings };
}

async function main() {
  console.log('=== NPC Tournaments Daily Health Checkup ===');
  console.log('Timestamp:', new Date().toISOString());

  const endpoints = await Promise.all([
    checkEndpoint('Frontend Home', FRONTEND_URL),
    checkEndpoint('Admin Portal', ADMIN_URL),
    checkEndpoint('Backend Root', BACKEND_URL),
    checkEndpoint('Backend Health', `${BACKEND_URL.replace(/\/$/, '')}/health`)
  ]);

  console.log('\n[1] Uptime & Latency');
  for (const ep of endpoints) {
    const coldTag = ep.coldStartWarning ? ' [COLD START >3s]' : '';
    console.log(`- ${ep.name}: ${ep.ok ? 'PASS' : 'FAIL'} (HTTP ${ep.status}, ${ep.latencyMs}ms)${coldTag}${ep.error ? ` - ${ep.error}` : ''}`);
    if (ep.body && ep.body.firestore) {
      console.log(`  Firestore: connected=${ep.body.firestore.connected}, latency=${ep.body.firestore.latencyMs}ms, sampled=${ep.body.firestore.sampledTournaments}, active=${ep.body.firestore.activeCount}, stuck=${ep.body.firestore.stuckCount}`);
    }
  }

  console.log('\n[2] TLS/SSL Certificates');
  const hosts = [...new Set([new URL(FRONTEND_URL).hostname, new URL(BACKEND_URL).hostname])];
  const certs = await Promise.all(hosts.map(checkTlsCert));
  for (const c of certs) {
    console.log(`- ${c.hostname}: ${c.ok ? 'PASS' : 'FAIL'} (${c.daysRemaining ?? '?'} days remaining, validTo=${c.validTo || c.error})`);
  }

  console.log('\n[3] Community Social Links');
  const socials = await Promise.all(
    SOCIAL_LINKS.map(async (s) => {
      const res = await checkEndpoint(s.name, s.url);
      const reachable = res.status >= 200 && res.status < 400;
      return { ...res, reachable };
    })
  );
  for (const s of socials) {
    console.log(`- ${s.name}: HTTP ${s.status} (${s.latencyMs}ms)${s.reachable ? '' : ' [Note: social platforms may rate-limit automated bots]'}`);
  }

  console.log('\n[4] Frontend Secret Scan');
  const secretScan = scanFrontendForSecrets();
  console.log(`- public/ secret scan: ${secretScan.ok ? 'PASS (0 secrets found)' : `FAIL (${secretScan.findings.join('; ')})`}`);

  const coreOk = endpoints.every((e) => e.ok) && certs.every((c) => c.ok) && secretScan.ok;
  console.log(`\nOverall Core Status: ${coreOk ? 'HEALTHY' : 'ATTENTION REQUIRED'}`);
  process.exit(coreOk ? 0 : 1);
}

main().catch((err) => {
  console.error('Health check failed unexpectedly:', err);
  process.exit(1);
});
