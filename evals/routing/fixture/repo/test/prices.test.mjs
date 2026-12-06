import assert from "node:assert/strict";
import { test } from "node:test";
import { bulkPrice, formatPrice, withTax } from "../src/prices.mjs";

test("withTax adds the rate and rounds to the cent", () => {
  assert.equal(withTax(1000, 0.2), 1200);
  assert.equal(withTax(999, 0.075), 1074);
});

test("bulkPrice is the unit price times the quantity", () => {
  assert.equal(bulkPrice(250, 4), 1000);
  assert.equal(bulkPrice(1999, 1), 1999);
});

test("formatPrice shows dollars and cents", () => {
  assert.equal(formatPrice(1999), "$19.99");
  assert.equal(formatPrice(5), "$0.05");
});
