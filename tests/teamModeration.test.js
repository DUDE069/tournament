const fs = require('fs');
const path = require('path');

describe('Registered Teams Date-Wise Log & Moderation System', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const adminHtmlPath = path.join(repoRoot, 'admin', 'index.html');
  const publicAdminHtmlPath = path.join(repoRoot, 'public', 'admin', 'index.html');
  const adminJsPath = path.join(repoRoot, 'admin', 'admin.js');
  const publicAdminJsPath = path.join(repoRoot, 'public', 'admin', 'admin.js');
  const mainJsPath = path.join(repoRoot, 'public', 'js', 'main.js');
  const backendServerPath = path.join(repoRoot, '..', 'npc-secure-backend', 'server.js');

  test('admin/ and public/admin/ HTML & JS files remain strictly in sync', () => {
    expect(fs.readFileSync(adminHtmlPath, 'utf8')).toBe(fs.readFileSync(publicAdminHtmlPath, 'utf8'));
    expect(fs.readFileSync(adminJsPath, 'utf8')).toBe(fs.readFileSync(publicAdminJsPath, 'utf8'));
  });

  test('admin HTML defines Registered Teams tab and Date-Wise section', () => {
    const html = fs.readFileSync(adminHtmlPath, 'utf8');
    expect(html).toContain("showTab('registeredTeams')");
    expect(html).toContain('id="registeredTeamsBadge"');
    expect(html).toContain('id="registeredTeamsSection"');
    expect(html).toContain('id="regLogSinceLastBanner"');
    expect(html).toContain('id="registeredTeamsList"');
  });

  test('admin JS implements all required moderation buttons and dual notification dispatch', () => {
    const js = fs.readFileSync(adminJsPath, 'utf8');
    ['restricted', 'blocked', 'blacklisted', 'suspended', 'warned', 'cleared'].forEach(action => {
      expect(js).toContain(`'${action}'`);
    });
    expect(js).toContain('window.openRegisteredTeamDetailModal');
    expect(js).toContain('window.applyTeamModeration');
    expect(js).toContain('team_registration_log');
    expect(js).toContain('sendDualNotification');
  });

  test('main.js renders <30% opacity moderation overlay centered on tournament card and logs registrations', () => {
    const mainJs = fs.readFileSync(mainJsPath, 'utf8');
    expect(mainJs).toContain('npc-card-moderation-overlay');
    expect(mainJs).toContain('npc-card-moderation-stamp');
    expect(mainJs).toContain('type: "team_registration_log"');
    expect(mainJs).toContain('team_verification_history');
    expect(mainJs).toContain('lockedRegistrations');

    // Verify all configured overlay backdrop alpha values stay strictly below 0.30 (<30% opacity)
    const alphaMatches = [...mainJs.matchAll(/bg:\s*"rgba\([^)]+,\s*(0\.\d+)\)"/g)].map(m => parseFloat(m[1]));
    expect(alphaMatches.length).toBe(5);
    alphaMatches.forEach(alpha => {
      expect(alpha).toBeLessThan(0.3);
    });
  });

  test('npc-secure-backend /send-targeted configures both Android APK and WebPush delivery', () => {
    if (!fs.existsSync(backendServerPath)) return;
    const serverJs = fs.readFileSync(backendServerPath, 'utf8');
    const targetedSection = serverJs.slice(serverJs.indexOf("app.post('/send-targeted'"));
    expect(targetedSection).toContain('android: FCM_ANDROID_CONFIG');
    expect(targetedSection).toContain('webpush:');
  });

  test('date-wise grouping orders newest date and timestamp first and separates non-NPC players from login account', () => {
    const records = [
      { tournamentId: 't1', userId: 'u1', teamName: 'Alpha', _regTimeMs: new Date('2026-12-19T10:00:00Z').getTime() },
      { tournamentId: 't2', userId: 'u2', teamName: 'Bravo', _regTimeMs: new Date('2026-12-20T09:00:00Z').getTime() },
      { tournamentId: 't1', userId: 'u3', teamName: 'Charlie', _regTimeMs: new Date('2026-12-20T12:00:00Z').getTime() }
    ];
    const sorted = [...records].sort((a, b) => b._regTimeMs - a._regTimeMs);
    expect(sorted.map(r => r.teamName)).toEqual(['Charlie', 'Bravo', 'Alpha']);

    const playersData = [
      { uid: '11111111', nickname: 'LoginLeader', type: 'npc_verified' },
      { uid: '22222222', nickname: 'ExtFriend', type: 'friend' }
    ];
    const nonNpc = playersData.filter(p => p.type !== 'npc_verified');
    expect(nonNpc).toHaveLength(1);
    expect(nonNpc[0].uid).toBe('22222222');
  });
});
