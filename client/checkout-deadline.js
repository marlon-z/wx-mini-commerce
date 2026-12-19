const WINDOW = 15 * 60 * 1000

// A resume never buys extra time. Missing cutoffs belong to historical
// records and must not grant another opportunity to open the cashier.
function deadline(row) {
  if (!row || !Number.isSafeInteger(row.expiresAt) || row.expiresAt <= 0 ||
      !Number.isSafeInteger(row.createdAt) || row.createdAt <= 0) return 0
  return Math.min(row.expiresAt, row.createdAt + WINDOW)
}

function remaining(row, now = Date.now()) {
  return Math.max(0, deadline(row) - now)
}

function countdown(row, now = Date.now()) {
  const seconds = Math.ceil(remaining(row, now) / 1000)
  if (!seconds) return ''
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
}

module.exports = { deadline, remaining, countdown }
