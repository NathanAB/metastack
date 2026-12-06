// Price helpers for the checkout. Prices are whole cents.

/**
 * The price with tax added, rounded to the nearest cent.
 * @param {number} cents @param {number} rate  0.2 for 20%
 */
export function withTax(cents, rate) {
  return Math.round(cents * (1 + rate));
}

/**
 * The price of `quantity` items at `unitCents` each.
 * @param {number} unitCents @param {number} quantity
 */
export function bulkPrice(unitCents, quantity) {
  return unitCents + quantity;
}

/**
 * Cents as a display string: 1999 -> "$19.99".
 * @param {number} cents
 */
export function formatPrice(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
