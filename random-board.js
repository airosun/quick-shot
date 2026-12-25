// Builds a shuffled board that uses exactly the same spaces as the board it is given, in a fair order.
// A layout is an array of 51 indexes into board.json: layout[n] says which classic space's type sits on space n.
const DIE = 6, LAST = 49;
const BOOSTS = ['Add 2', 'Add 3', 'Double'];
const RULES = {
  // First and last space each type may use. No movement boosts on the final stretch (38-49), and
  // Choose stops at 43 so nobody can simply choose the exact number that lands on GOAL.
  range: { 'Choose': [1, 43], 'Swap': [5, 43], 'Double': [4, 37], 'Add 2': [1, 37], 'Add 3': [1, 37], 'Locked Out': [28, LAST], '50:50': [3, 44] },
  // Minimum distance between two spaces of the same type.
  same: { 'Choose': 9, 'Swap': 9, 'Piggy Back': 8, 'Solo': 7, 'Head Start': 7, 'Hint': 6, '50:50': 12, 'Add 2': 6, 'Add 3': 6, 'Locked Out': 2 },
  boostGap: 3,      // boosts are never bunched together
  maxBlankRun: 3
};
// Strong spaces that must be out of reach of a Choose roll, in either direction.
const CHOOSE_AVOIDS = ['Swap', 'Double'];
const ORDER = ['Choose', 'Swap', 'Double', 'Locked Out', 'Add 3', 'Add 2', 'Piggy Back', 'Solo', 'Head Start', '50:50', 'Hint'];

function fits(types, n, type) {
  const [lo, hi] = RULES.range[type] || [1, LAST];
  if (types[n] || n < lo || n > hi) return false;
  for (let m = 1; m <= LAST; m++) {
    const other = types[m]; if (!other) continue; const d = Math.abs(m - n);
    if (other === type && d < (RULES.same[type] || 1)) return false;
    if (type === 'Choose' && CHOOSE_AVOIDS.includes(other) && d <= DIE) return false;
    if (other === 'Choose' && CHOOSE_AVOIDS.includes(type) && d <= DIE) return false;
    if (BOOSTS.includes(type) && BOOSTS.includes(other) && d < RULES.boostGap) return false;
  }
  return true;
}
function attempt(counts) {
  const types = Array(LAST + 2).fill(null);
  const names = [...ORDER.filter(t => counts[t]), ...Object.keys(counts).filter(t => !ORDER.includes(t) && t !== 'Blank Space')];
  for (const type of names) for (let k = 0; k < counts[type]; k++) {
    const spots = []; for (let n = 1; n <= LAST; n++) if (fits(types, n, type)) spots.push(n);
    if (!spots.length) return null;
    types[spots[Math.floor(Math.random() * spots.length)]] = type;
  }
  let run = 0;
  for (let n = 1; n <= LAST; n++) { if (types[n]) run = 0; else { types[n] = 'Blank Space'; if (++run > RULES.maxBlankRun) return null; } }
  return types;
}
function randomLayout(classic) {
  const pool = {}; classic.slice(1, LAST + 1).forEach(c => (pool[c.type] = pool[c.type] || []).push(c.n));
  const counts = Object.fromEntries(Object.entries(pool).map(([t, a]) => [t, a.length]));
  for (let i = 0; i < 20000; i++) {
    const types = attempt(counts); if (!types) continue;
    return classic.map((c, n) => n === 0 || n === LAST + 1 ? n : pool[types[n]].pop());
  }
  return null; // caller falls back to the classic board
}
module.exports = { randomLayout };
