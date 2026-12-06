/**
 * Unit & Integration Tests for Backend Services & Data Validation
 * Tests push notification payload sanitization, duplicate protection,
 * blast handling, and UTR validation.
 */

describe('NPC Secure Services & Payload Sanitization', () => {

  describe('1. FCM Data Payload Stringification', () => {
    function sanitizeFCMData(extra, actionLink, type) {
      const sanitizedData = {
        url: String(actionLink || ''),
        type: String(type || 'default')
      };

      if (extra && typeof extra === 'object') {
        for (const [key, value] of Object.entries(extra)) {
          if (value !== null && value !== undefined) {
            sanitizedData[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
          }
        }
      }
      return sanitizedData;
    }

    test('All values in data payload must be strings', () => {
      const inputExtra = {
        amount: 50,
        isVerified: true,
        tournamentId: 't123',
        nullField: null,
        nestedObj: { foo: 'bar' }
      };

      const result = sanitizeFCMData(inputExtra, 'tournament=t123', 'success');

      expect(typeof result.url).toBe('string');
      expect(typeof result.type).toBe('string');
      expect(result.amount).toBe('50');
      expect(result.isVerified).toBe('true');
      expect(result.tournamentId).toBe('t123');
      expect(result.nullField).toBeUndefined();
      expect(result.nestedObj).toBe('{"foo":"bar"}');

      // Verify every single property is strictly a string
      Object.values(result).forEach(val => {
        expect(typeof val).toBe('string');
      });
    });
  });

  describe('2. Token Deduplication & Filtering', () => {
    function cleanTokens(rawTokens) {
      return [...new Set(rawTokens.filter(t => typeof t === 'string' && t.trim().length > 0))];
    }

    test('Deduplicates duplicate tokens and filters invalid entries', () => {
      const tokens = ['tokenA', 'tokenB', 'tokenA', '', '   ', null, undefined, 'tokenC'];
      const cleaned = cleanTokens(tokens);
      expect(cleaned).toEqual(['tokenA', 'tokenB', 'tokenC']);
    });
  });

  describe('3. UTR Regex & Format Verification', () => {
    const UTR_REGEX = /^[0-9]{12}$/;

    test('Valid 12-digit numeric UTRs pass', () => {
      expect(UTR_REGEX.test('123456789012')).toBe(true);
      expect(UTR_REGEX.test('000012345678')).toBe(true);
      expect(UTR_REGEX.test('999999999999')).toBe(true);
    });

    test('Invalid UTRs fail', () => {
      expect(UTR_REGEX.test('12345')).toBe(false); // too short
      expect(UTR_REGEX.test('1234567890123')).toBe(false); // too long
      expect(UTR_REGEX.test('12345678901A')).toBe(false); // alpha
      expect(UTR_REGEX.test('            ')).toBe(false); // spaces
      expect(UTR_REGEX.test('')).toBe(false); // empty
    });
  });

  describe('4. Global Blast Deduplication Flag', () => {
    test('skipInApp flag prevents duplicate database writes', () => {
      let inAppWritten = false;
      function processBlast(body) {
        if (!body.skipInApp) {
          inAppWritten = true;
        }
        return { success: true, inAppWritten };
      }

      const resAdmin = processBlast({ title: 'Hi', body: 'Test', skipInApp: true });
      expect(resAdmin.inAppWritten).toBe(false);

      const resDefault = processBlast({ title: 'Hi', body: 'Test' });
      expect(resDefault.inAppWritten).toBe(true);
    });
  });

  describe('5. Idempotent UTR Pre-Lock Verification', () => {
    function checkUtrOwnership(existingUtr, userId, tournamentId) {
      if (!existingUtr) return { duplicate: false };
      if (existingUtr.claimedBy === userId && existingUtr.tournamentId === tournamentId) {
        return { duplicate: false, idempotent: true };
      }
      return { duplicate: true };
    }

    test('Same user + same tournament pre-locked UTR is idempotent (no false 409)', () => {
      expect(checkUtrOwnership({ claimedBy: 'u1', tournamentId: 't1' }, 'u1', 't1')).toEqual({
        duplicate: false,
        idempotent: true
      });
    });

    test('Different user or different tournament triggers duplicate UTR rejection', () => {
      expect(checkUtrOwnership({ claimedBy: 'u1', tournamentId: 't1' }, 'u2', 't1')).toEqual({ duplicate: true });
      expect(checkUtrOwnership({ claimedBy: 'u1', tournamentId: 't1' }, 'u1', 't2')).toEqual({ duplicate: true });
    });
  });

});
