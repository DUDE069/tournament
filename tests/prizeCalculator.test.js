/**
 * Unit tests for NPC Tournaments Prize Auto-Fill Calculation Engine
 * Testing strictly against the rules specified in:
 * NPC TOURNAMENTS - UPDATED PRIZE DISTRIBUTION
 */

function calculatePrizeDistribution(entryFee, numberOfTeams, adminPercentage = 25) {
  const fee = Math.max(0, Number(entryFee) || 0);
  const teams = Math.max(0, Number(numberOfTeams) || 0);
  let adminPct = Number(adminPercentage);
  if (isNaN(adminPct) || adminPct < 20 || adminPct > 30) {
    adminPct = 25; // Default fallback to 25% if outside 20%-30%
  }

  if (fee <= 0 || teams <= 0) {
    return {
      entryFee: fee,
      numberOfTeams: teams,
      totalCollection: 0,
      adminPercentage: adminPct,
      initialAdminPool: 0,
      initialPrizePool: 0,
      firstPrize: 0,
      secondPrize: 0,
      thirdPrize: 0,
      finalAdminPool: 0,
      guaranteeDifference: 0,
      guaranteeApplied: false,
      isFinanciallyViable: true,
      warning: null,
      isValid: true
    };
  }

  // 1. Total Collection = Entry Fee × Number of Teams
  const totalCollection = fee * teams;

  // 2. Initial Admin Pool = Total Collection × Admin Percentage
  const initialAdminPool = Math.round(totalCollection * (adminPct / 100));

  // 3. Initial Prize Pool = Total Collection - Initial Admin Pool
  const initialPrizePool = totalCollection - initialAdminPool;

  // 4. Initial Prize Distribution:
  //    First Position = 60% of Prize Pool
  //    Second Position = 25% of Prize Pool
  //    Third Position = Remaining 15%
  const firstPrize = Math.round(initialPrizePool * 0.60);
  const secondPrize = Math.round(initialPrizePool * 0.25);
  let thirdPrize = initialPrizePool - firstPrize - secondPrize;

  // 5. THIRD POSITION GUARANTEE:
  //    Minimum Third Prize = Entry Fee
  //    If Third Prize < Entry Fee:
  //        Difference = Entry Fee - Third Prize
  //        Third Prize = Entry Fee
  //        Admin Pool = Admin Pool - Difference
  //    Do not deduct this difference from first or second position.
  let guaranteeDifference = 0;
  let guaranteeApplied = false;
  let finalAdminPool = initialAdminPool;

  if (thirdPrize < fee) {
    guaranteeDifference = fee - thirdPrize;
    thirdPrize = fee;
    finalAdminPool = initialAdminPool - guaranteeDifference;
    guaranteeApplied = true;
  }

  // 6. FINAL VALIDATION:
  //    First Prize + Second Prize + Third Prize + Admin Pool = Total Collection
  const totalAccounted = firstPrize + secondPrize + thirdPrize + finalAdminPool;
  const isValid = totalAccounted === totalCollection;

  // 7. ADMIN PROTECTION:
  //    Third-place guarantee has priority over admin earnings.
  //    If the admin pool is insufficient to cover the third-place guarantee,
  //    display a warning and indicate that the guarantee is not financially possible.
  let isFinanciallyViable = true;
  let warning = null;

  if (finalAdminPool < 0) {
    isFinanciallyViable = false;
    warning = `Warning: The 3rd place guarantee (₹${fee}) cannot be financially covered by the admin pool (₹${initialAdminPool}) under current settings. Admin pool would be negative (-₹${Math.abs(finalAdminPool)}).`;
  }

  return {
    entryFee: fee,
    numberOfTeams: teams,
    totalCollection,
    adminPercentage: adminPct,
    initialAdminPool,
    initialPrizePool,
    firstPrize,
    secondPrize,
    thirdPrize,
    finalAdminPool,
    guaranteeDifference,
    guaranteeApplied,
    isFinanciallyViable,
    warning,
    isValid
  };
}

describe('NPC Tournaments - Prize Auto-Fill Calculation Engine', () => {

  describe('Table Baseline & Guarantee Tests', () => {
    test('Entry ₹20, Teams 6 -> Third prize guaranteed to ₹20, sum equals ₹120', () => {
      const res = calculatePrizeDistribution(20, 6, 25);
      expect(res.totalCollection).toBe(120);
      expect(res.thirdPrize).toBe(20); // Guaranteed to entry fee
      expect(res.guaranteeApplied).toBe(true);
      expect(res.guaranteeDifference).toBe(7); // 20 - 13 = 7
      expect(res.firstPrize).toBe(54); // 60% of 90
      expect(res.secondPrize).toBe(23); // 25% of 90 rounded
      expect(res.finalAdminPool).toBe(23); // 30 - 7 = 23
      expect(res.firstPrize + res.secondPrize + res.thirdPrize + res.finalAdminPool).toBe(120);
      expect(res.isValid).toBe(true);
      expect(res.isFinanciallyViable).toBe(true);
    });

    test('Entry ₹20, Teams 8 -> Third prize guaranteed to ₹20, sum equals ₹160', () => {
      const res = calculatePrizeDistribution(20, 8, 25);
      expect(res.totalCollection).toBe(160);
      expect(res.thirdPrize).toBe(20);
      expect(res.guaranteeApplied).toBe(true);
      expect(res.firstPrize).toBe(72);
      expect(res.secondPrize).toBe(30);
      expect(res.finalAdminPool).toBe(38);
      expect(res.isValid).toBe(true);
    });

    test('Entry ₹20, Teams 10 -> Third prize already >= entry fee', () => {
      const res = calculatePrizeDistribution(20, 10, 25);
      expect(res.totalCollection).toBe(200);
      expect(res.thirdPrize).toBeGreaterThanOrEqual(20);
      expect(res.isValid).toBe(true);
      expect(res.firstPrize + res.secondPrize + res.thirdPrize + res.finalAdminPool).toBe(200);
    });

    test('Entry ₹20, Teams 12 -> Standard full lobby', () => {
      const res = calculatePrizeDistribution(20, 12, 25);
      expect(res.totalCollection).toBe(240);
      expect(res.thirdPrize).toBe(27);
      expect(res.thirdPrize).toBeGreaterThanOrEqual(20);
      expect(res.isValid).toBe(true);
    });

    test('Entry ₹40, Teams 6 -> Guarantee applied, 3rd gets ₹40', () => {
      const res = calculatePrizeDistribution(40, 6, 25);
      expect(res.totalCollection).toBe(240);
      expect(res.thirdPrize).toBe(40);
      expect(res.guaranteeApplied).toBe(true);
      expect(res.isValid).toBe(true);
      expect(res.firstPrize + res.secondPrize + res.thirdPrize + res.finalAdminPool).toBe(240);
    });

    test('Entry ₹60, Teams 6 -> Guarantee applied, 3rd gets ₹60', () => {
      const res = calculatePrizeDistribution(60, 6, 25);
      expect(res.totalCollection).toBe(360);
      expect(res.thirdPrize).toBe(60);
      expect(res.guaranteeApplied).toBe(true);
      expect(res.isValid).toBe(true);
    });

    test('Entry ₹60, Teams 12 -> Full lobby with ₹60', () => {
      const res = calculatePrizeDistribution(60, 12, 25);
      expect(res.totalCollection).toBe(720);
      expect(res.thirdPrize).toBe(81);
      expect(res.firstPrize).toBe(324);
      expect(res.secondPrize).toBe(135);
      expect(res.finalAdminPool).toBe(180);
      expect(res.isValid).toBe(true);
    });
  });

  describe('Custom Entry Fees & Admin Percentages', () => {
    test('Custom Entry ₹30, Teams 12', () => {
      const res = calculatePrizeDistribution(30, 12, 25);
      expect(res.totalCollection).toBe(360);
      expect(res.thirdPrize).toBeGreaterThanOrEqual(30);
      expect(res.isValid).toBe(true);
    });

    test('Custom Entry ₹75, Teams 8 with 20% Admin Cut', () => {
      const res = calculatePrizeDistribution(75, 8, 20);
      expect(res.totalCollection).toBe(600);
      expect(res.adminPercentage).toBe(20);
      expect(res.thirdPrize).toBeGreaterThanOrEqual(75);
      expect(res.isValid).toBe(true);
    });

    test('Custom Entry ₹50, Teams 10 with 30% Admin Cut', () => {
      const res = calculatePrizeDistribution(50, 10, 30);
      expect(res.totalCollection).toBe(500);
      expect(res.adminPercentage).toBe(30);
      expect(res.thirdPrize).toBeGreaterThanOrEqual(50);
      expect(res.isValid).toBe(true);
    });
  });

  describe('Financial Protection & Warning Checks', () => {
    test('Insufficient teams to cover 3rd place guarantee triggers warning', () => {
      // 2 teams with ₹100 entry fee
      // Collection = 200, Admin 25% = 50, Prize Pool = 150
      // 1st = 90, 2nd = 38, 3rd = 22.
      // 3rd guarantee diff = 100 - 22 = 78.
      // Admin = 50 - 78 = -28 (Negative!).
      const res = calculatePrizeDistribution(100, 2, 25);
      expect(res.isFinanciallyViable).toBe(false);
      expect(res.warning).not.toBeNull();
      expect(res.finalAdminPool).toBeLessThan(0);
      expect(res.isValid).toBe(true); // Total equation still balances mathematically
    });

    test('Zero or invalid entry fee handles gracefully', () => {
      const res = calculatePrizeDistribution(0, 12, 25);
      expect(res.totalCollection).toBe(0);
      expect(res.firstPrize).toBe(0);
      expect(res.secondPrize).toBe(0);
      expect(res.thirdPrize).toBe(0);
      expect(res.finalAdminPool).toBe(0);
      expect(res.isFinanciallyViable).toBe(true);
      expect(res.warning).toBeNull();
    });
  });
});
