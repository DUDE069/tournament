const fs = require('fs');
const path = require('path');

describe('Synchronized Refinement Plan Verification', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'public', 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'style.css'), 'utf8');
  const mainJs = fs.readFileSync(path.join(repoRoot, 'public', 'js', 'main.js'), 'utf8');
  const aboutHtml = fs.readFileSync(path.join(repoRoot, 'public', 'about.html'), 'utf8');
  const privacyHtml = fs.readFileSync(path.join(repoRoot, 'public', 'privacy.html'), 'utf8');
  const termsHtml = fs.readFileSync(path.join(repoRoot, 'public', 'terms.html'), 'utf8');
  const refundHtml = fs.readFileSync(path.join(repoRoot, 'public', 'refund.html'), 'utf8');
  const contactHtml = fs.readFileSync(path.join(repoRoot, 'public', 'contact.html'), 'utf8');
  const backendServerPath = path.join(repoRoot, '..', 'npc-secure-backend', 'server.js');

  test('1. Card headers avoid mid-word break-all and use overflow-wrap: break-word + word-break: normal', () => {
    expect(styleCss).not.toMatch(/\.card-header-title[\s\S]*?word-break:\s*break-all/);
    expect(styleCss).toMatch(/\.card-header-title\s*\{[\s\S]*?word-break:\s*normal;[\s\S]*?overflow-wrap:\s*break-word;/);
  });

  test('2. formatLeaderboardTitle formats slug-style titles cleanly without mutating DB keys', () => {
    const fnMatch = mainJs.match(/const LEADERBOARD_ACRONYMS = new Set\([^)]+\);\s*function formatLeaderboardTitle\(rawTitle\)[\s\S]*?\n\}/);
    expect(fnMatch).not.toBeNull();
    const formatLeaderboardTitle = new Function(`${fnMatch[0]}; return formatLeaderboardTitle;`)();

    expect(formatLeaderboardTitle('10-PM custom-room-headshot-4')).toBe('10:00 PM Custom Room (Headshot 4)');
    expect(formatLeaderboardTitle('10-PM CUSTOM-ROOM-HEADSHOT-4')).toBe('10:00 PM Custom Room (Headshot 4)');
    expect(formatLeaderboardTitle('8-30-PM bgmi-custom-room-squad-2')).toBe('8:30 PM BGMI Custom Room (Squad 2)');
    expect(formatLeaderboardTitle('BGMI Sunday Cup')).toBe('BGMI Sunday Cup');
  });

  test('3. Leaderboard preserves live table and includes dynamic empty-state banner', () => {
    expect(indexHtml).toContain('id="leaderboardEmptyState"');
    expect(indexHtml).toContain('Match results are pending and will appear here once the lobby concludes.');
    expect(indexHtml).toContain('id="leaderboardContainer"');
    expect(mainJs).toContain('emptyBanner.style.display = hasScores ? "none" : "block"');
  });

  test('4. Closed tournament button has muted inactive style while keeping active CTAs unchanged', () => {
    expect(styleCss).toContain('.card .join-btn.btn-closed');
    expect(styleCss).toContain('.card .join-btn:disabled');
    expect(mainJs).toContain('const isClosed = Boolean(hasStarted || t.status === \'closed\');');
    expect(mainJs).toContain('btn-closed');
  });

  test('5. Leaderboard headers and Calendar Today use darker #1d4ed8 blue for WCAG >= 4.5:1 contrast', () => {
    expect(styleCss).toMatch(/\.leaderboard-table th\s*\{[\s\S]*?background:\s*#1d4ed8;/);
    expect(styleCss).toMatch(/\.day\.today\s*\{[\s\S]*?background:\s*#1d4ed8;/);
    expect(styleCss).toMatch(/\.legend-box\.today\s*\{\s*background:\s*#1d4ed8;/);
  });

  test('6. Hero slider has accessibility landmark role="region"', () => {
    expect(indexHtml).toContain('id="heroSlider" role="region" aria-label="Featured Esports Banners"');
  });

  test('7. Branding typo fixed and section empty states left-aligned', () => {
    expect(indexHtml).toContain('<h1>Welcome to NPC Tournaments</h1>');
    expect(indexHtml).not.toContain("Welcome to NPC'S tournaments");
    expect(styleCss).toMatch(/\.card-container \.empty-msg\s*\{[\s\S]*?text-align:\s*left;/);
  });

  test('8. FAQ accordion rows have subtle lift and border', () => {
    expect(indexHtml).toContain('background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.12);');
  });

  test('9. Standardized social CTAs and WhatsApp community button present', () => {
    expect(indexHtml).toContain('https://chat.whatsapp.com/L7cf0LCwP8qDNEtf6GVt2N');
    expect(indexHtml).toContain('target="_blank" rel="noopener noreferrer" class="discord-btn whatsapp-btn"');
    expect(indexHtml).toContain('Join Discord');
    expect(indexHtml).toContain('Watch on YouTube');
    expect(indexHtml).toContain('Follow on Instagram');
    expect(indexHtml).toContain('Join WhatsApp');
    expect(styleCss).toContain('.whatsapp-btn');
  });

  test('10. Policy pages distinguish the 3 identities, avoid fake claims, and include TODOs', () => {
    [indexHtml, aboutHtml, privacyHtml, termsHtml, refundHtml, contactHtml].forEach(doc => {
      expect(doc).not.toContain("NPC's Esports Tournaments");
    });
    expect(aboutHtml).toContain('NPC Tournaments');
    expect(aboutHtml).toContain('NPC Esports');
    expect(aboutHtml).toContain('NPC Universe ESP');
    expect(aboutHtml).toContain('not affiliated with, sponsored by, or endorsed by Garena');
    expect(privacyHtml).toContain('do not sell, rent, or trade your personal data');
    expect(privacyHtml).toContain('TODO');
    expect(termsHtml).toContain('TODO');
    expect(refundHtml).toContain('TODO');
    expect(refundHtml).not.toContain('5 to 10 minutes');
  });

  test('11. Backend defines /health and /api/health endpoints', () => {
    if (!fs.existsSync(backendServerPath)) return;
    const serverJs = fs.readFileSync(backendServerPath, 'utf8');
    expect(serverJs).toContain("app.get('/health'");
    expect(serverJs).toContain("app.get('/api/health'");
  });
});
