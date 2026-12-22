const fs = require('fs');
const path = require('path');

describe('Admin Application Classification', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const adminJsPath = path.join(repoRoot, 'admin', 'admin.js');
  const publicAdminJsPath = path.join(repoRoot, 'public', 'admin', 'admin.js');

  test('admin/admin.js and public/admin/admin.js never call undefined classifyApplications', () => {
    [adminJsPath, publicAdminJsPath].forEach(filePath => {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('function classifyUnifiedApplications(items)');
      expect(content).not.toMatch(/\bclassifyApplications\s*\(/);
    });
  });

  test('classifyUnifiedApplications classifies pending, accepted, payment-submitted, and rejected items', () => {
    const content = fs.readFileSync(adminJsPath, 'utf8');
    const match = content.match(/function classifyUnifiedApplications\(items\)\s*\{[\s\S]*?\n\}/);
    expect(match).not.toBeNull();

    const classifyUnifiedApplications = new Function(`${match[0]}; return classifyUnifiedApplications;`)();
    const items = [
      { id: '1', status: 'pending' },
      { id: '2', status: 'approved' },
      { id: '3', status: 'accepted' },
      { id: '4', status: 'rejected' },
      { id: '5', status: 'pending', paymentStatus: 'submitted', utr: '123456789012' },
      { id: '6', status: 'pending', paymentStatus: 'pending_verification', paymentUtr: '999999999999' },
      { id: '7', status: 'pending', paymentStatus: 'submitted' }
    ];

    const result = classifyUnifiedApplications(items);
    expect(result.pending.map(d => d.id)).toEqual(['1', '7']);
    expect(result.accepted.map(d => d.id)).toEqual(['2', '3', '5', '6']);
    expect(result.rejected.map(d => d.id)).toEqual(['4']);
  });
});
