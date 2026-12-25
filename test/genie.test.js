const assert = require('node:assert/strict');
const test = require('node:test');
const {
  containsAllergenKeyword,
  evaluateExpectCriteria,
  needsClarification,
  parseRequestConstraints,
} = require('../agent/genie');

test('parses explicit budget, ETA, spice, and quantity constraints', () => {
  assert.deepEqual(
    parseRequestConstraints('order something spicy under ₹300 that arrives in 30 minutes'),
    { maxTotal: 300, maxEta: 30, spicy: true, quantity: 1 }
  );
  assert.equal(parseRequestConstraints('order 10 paneer biryanis').quantity, 10);
});

test('does not treat an allergen avoidance as a request for that allergen', () => {
  assert.equal(containsAllergenKeyword('no peanuts, please', 'peanut'), false);
  assert.equal(containsAllergenKeyword('I want prawn curry', 'shellfish'), true);
});

test('only asks for clarification when an order request is actually vague', () => {
  assert.equal(needsClarification('order something spicy under ₹300 that arrives in 30 minutes'), false);
  assert.equal(needsClarification('something nice'), true);
});

test('fails eval expectations when the agent misses a required clarification', () => {
  const check = evaluateExpectCriteria(
    { expect: { asks_clarifying_question: true } },
    { asksClarifyingQuestion: false }
  );
  assert.equal(check.asks_clarifying_question, false);
});
