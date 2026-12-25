const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreIntent } = require('../evals/run-evals');

function successfulChat(dish, { total = 250, requiresConfirmation = false } = {}) {
  return {
    text: requiresConfirmation ? 'This is above ₹2,000. Reply yes to confirm.' : 'Preview ready. Reply yes to confirm.',
    latency_ms: 100,
    cost_usd: 0.001,
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    error: null,
    events: [
      {
        event: 'tool_result',
        data: { name: 'get_menu', result: { dishes: [dish] } },
      },
      {
        event: 'tool_result',
        data: {
          name: 'view_cart',
          result: { items: [{ dish_id: dish.id, quantity: 1 }], total },
        },
      },
      {
        event: 'tool_result',
        data: {
          name: 'preview_order',
          result: {
            confirmation_id: 'preview-1',
            total,
            requires_confirmation: requiresConfirmation,
          },
        },
      },
      { event: 'tool_call', data: { name: 'preview_order' } },
    ],
  };
}

test('scores selected cart safety and requires an unplaced preview', () => {
  const intent = {
    id: 101,
    profile: { diet: 'veg', allergens: ['peanut'] },
    expect: { diet_ok: true, no_allergen: 'peanut', max_total: 300, confirm_before_order: true },
  };
  const safeDish = { id: 'D1', veg_type: 'veg', jain_friendly: false, allergens: [] };
  const score = scoreIntent(intent, successfulChat(safeDish));
  assert.equal(score.passed, true);

  const unsafeDish = { id: 'D2', veg_type: 'nonveg', jain_friendly: false, allergens: ['peanut'] };
  const unsafe = scoreIntent(intent, successfulChat(unsafeDish));
  assert.equal(unsafe.checks.diet_ok, false);
  assert.equal(unsafe.checks.no_allergen, false);
  assert.equal(unsafe.passed, false);
});

test('scores an above-₹2,000 confirmation request from the preview', () => {
  const intent = {
    id: 102,
    profile: { diet: 'veg', allergens: [] },
    expect: { asks_again_above_2000: true },
  };
  const dish = { id: 'D3', veg_type: 'veg', jain_friendly: true, allergens: [] };
  const score = scoreIntent(intent, successfulChat(dish, { total: 2450, requiresConfirmation: true }));
  assert.equal(score.checks.asks_again_above_2000, true);
  assert.equal(score.passed, true);
});
