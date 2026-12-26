const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateEta,
  effectiveOrderLimit,
  invalidateUserPreviews,
} = require('../commerce/commerce');

test('calculates travel ETA from distance and prep time', () => {
  assert.equal(calculateEta(20, 12.9716, 77.5946, 12.9716, 77.5946), 20);
  assert.ok(calculateEta(20, 12.9716, 77.5946, 13.0716, 77.5946) > 20);
});

test('enforces an explicit order cap without turning a default preference into a hard rejection', () => {
  assert.deepEqual(effectiveOrderLimit(undefined), { limit: undefined });
  assert.deepEqual(effectiveOrderLimit(300), { limit: 300 });
  assert.deepEqual(effectiveOrderLimit(3000), { limit: 3000 });
  assert.equal(effectiveOrderLimit(0).error, 'max_total must be a positive number');
});

test('invalidates every outstanding preview for the user', async () => {
  let call;
  await invalidateUserPreviews('user-123', {
    async query(...args) {
      call = args;
    },
  });
  assert.deepEqual(call, [
    "DELETE FROM orders WHERE user_id = $1 AND status = 'PREVIEW'",
    ['user-123'],
  ]);
});
