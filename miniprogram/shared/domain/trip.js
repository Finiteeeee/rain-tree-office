function normalizeTripName(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toUpperCase() : '';
}

function validateTrip({ name, departureDate }) {
  if (!normalizeTripName(name)) return { ok: false, reason: 'TRIP_NAME_REQUIRED' };
  if (typeof departureDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(departureDate)) return { ok: false, reason: 'DATE_REQUIRED' };
  const date = new Date(`${departureDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== departureDate || departureDate < '0001-01-01') return { ok: false, reason: 'INVALID_DATE' };
  return { ok: true, key: JSON.stringify([normalizeTripName(name), departureDate]) };
}

module.exports = { normalizeTripName, validateTrip };
