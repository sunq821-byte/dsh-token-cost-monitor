/**
 * Phase 3 verification of the pure host logic: no double billing, per-session
 * isolation, pricing, state normalization, and credential-leakage guards.
 * Run with: node test/verify.mjs
 */

import assert from 'node:assert/strict';
import {
  fold,
  makeView,
  parseState,
  projectBalance,
  isUsableKey,
} from '../index.js';

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL  ${name}: ${error.message}`);
  }
}

const init = () => ({ byModel: {}, calls: [], last: null, lastModel: null });

function usage(input, output, cacheRead = 0, cacheWrite = 0) {
  return { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite };
}

function message(turn, step, sample, model = 'm1', provider = 'deepseek') {
  return {
    type: 'assistant/message',
    data: { turn, step, usage: sample, message: { source: { provider, model } } },
  };
}

// --- Double billing --------------------------------------------------------

check('repeating the same attempt sample keeps one call (no double billing)', () => {
  let state = init();
  state = fold(state, message(1, 1, usage(100, 10, 50)));
  state = fold(state, message(1, 1, usage(100, 10, 50)));
  assert.equal(state.calls.length, 1);
  assert.equal(state.byModel.m1.calls, 1);
  assert.equal(state.byModel.m1.inputTokens, 100);
});

check('a newer sample for the same attempt replaces, not adds', () => {
  let state = init();
  state = fold(state, message(1, 1, usage(100, 10)));
  state = fold(state, message(1, 1, usage(120, 12)));
  assert.equal(state.calls.length, 1);
  assert.equal(state.byModel.m1.calls, 1);
  assert.equal(state.byModel.m1.inputTokens, 120);
  assert.equal(state.byModel.m1.outputTokens, 12);
});

check('a retry opens a new billed attempt', () => {
  let state = init();
  state = fold(state, message(1, 1, usage(100, 10)));
  state = fold(state, { type: 'llm/retry-started', data: { turn: 1, step: 1 } });
  state = fold(state, message(1, 1, usage(120, 12)));
  assert.equal(state.calls.length, 2);
  assert.equal(state.byModel.m1.calls, 2);
  assert.equal(state.byModel.m1.inputTokens, 220);
  assert.equal(state.byModel.m1.outputTokens, 22);
});

check('a retry for another turn leaves the attempt slot alone', () => {
  let state = init();
  state = fold(state, message(1, 1, usage(100, 10)));
  assert.equal(fold(state, { type: 'llm/retry-started', data: { turn: 2, step: 1 } }), state);
});

check('different turns and steps accumulate', () => {
  let state = init();
  state = fold(state, message(1, 1, usage(100, 10)));
  state = fold(state, message(1, 2, usage(50, 5)));
  state = fold(state, message(2, 1, usage(200, 20)));
  assert.equal(state.calls.length, 3);
  assert.equal(state.byModel.m1.calls, 3);
  assert.equal(state.byModel.m1.inputTokens, 350);
});

check('an event with no usable usage is ignored (no fabricated cost)', () => {
  const state = init();
  const noUsage = { type: 'assistant/message', data: { turn: 1, step: 1, message: { source: { provider: 'p', model: 'm1' } } } };
  assert.equal(fold(state, noUsage), state);
  assert.equal(fold(state, message(1, 1, usage(-1, 10))), state);
  assert.equal(fold(state, message(1, 1, usage(1.5, 10))), state);
  assert.equal(fold(state, message(1, 1, usage(Number.NaN, 10))), state);
  assert.equal(fold(state, message(1, 1, usage(10, 10, -3))), state);
});

check('recent calls are capped while totals keep accumulating', () => {
  let state = init();
  for (let index = 0; index < 60; index += 1) state = fold(state, message(index + 1, 1, usage(10, 1)));
  assert.equal(state.calls.length, 50);
  assert.equal(state.byModel.m1.calls, 60);
  assert.equal(state.byModel.m1.inputTokens, 600);
});

// --- Per-session isolation -------------------------------------------------

check('independent states do not share data (per-session isolation)', () => {
  const a = init();
  const b = init();
  const a2 = fold(a, message(1, 1, usage(100, 10)));
  const b2 = fold(b, message(1, 1, usage(200, 20)));
  assert.notEqual(a2, b2);
  assert.equal(a2.byModel.m1.inputTokens, 100);
  assert.equal(b2.byModel.m1.inputTokens, 200);
  assert.equal(a.calls.length, 0);
  assert.equal(b.calls.length, 0);
});

// --- Pricing and view ------------------------------------------------------

check('the view prices configured models and flags unknown ones', () => {
  const view = makeView({ m1: { input: 0.001, output: 0.002, cacheRead: 0.0005, cacheWrite: 0 } });
  let state = init();
  state = fold(state, message(1, 1, usage(1000, 100, 200)));
  state = fold(state, message(1, 2, usage(500, 50), 'm2'));
  const value = view(state);
  assert.equal(value.calls, 2);
  assert.equal(value.inputTokens, 1500);
  assert.equal(value.outputTokens, 150);
  assert.equal(value.cacheTokens, 200);
  assert.ok(Math.abs(value.total - 1.3) < 1e-9, `total ${value.total}`);
  assert.equal(value.unpricedCalls, 1);
  assert.equal(value.recentCalls.length, 2);
  assert.equal(value.recentCalls[0].priced, true);
  assert.equal(value.recentCalls[1].priced, false);
  assert.equal(value.lastModel, 'm2');
});

check('the view reuses its reference for an unchanged state', () => {
  const view = makeView({});
  let state = init();
  state = fold(state, message(1, 1, usage(10, 1)));
  assert.equal(view(state), view(state));
});

check('the view tolerates a malformed persisted state', () => {
  const view = makeView({});
  const value = view({ byModel: null, calls: 'nope', lastModel: null });
  assert.equal(value.calls, 0);
  assert.deepEqual(value.recentCalls, []);
});

// --- State validation ------------------------------------------------------

check('parseState normalizes malformed persisted state', () => {
  const state = parseState({
    byModel: { m1: { inputTokens: -5, outputTokens: 'x' } },
    calls: [{ provider: 1, model: 'm', inputTokens: 2 }],
    last: { turn: 'a' },
    lastModel: null,
  });
  assert.equal(state.byModel.m1.inputTokens, 0);
  assert.equal(state.byModel.m1.outputTokens, 0);
  assert.equal(state.calls[0].provider, 'unknown');
  assert.equal(state.calls[0].inputTokens, 2);
  assert.equal(state.last, null);
  assert.equal(state.lastModel, null);
});

check('parseState rejects a non-object state', () => {
  assert.deepEqual(parseState(null), { byModel: {}, calls: [], last: null, lastModel: null });
  assert.deepEqual(parseState('x'), { byModel: {}, calls: [], last: null, lastModel: null });
});

// --- Credential handling ---------------------------------------------------

check('projectBalance drops unknown upstream fields (no key leakage)', () => {
  const out = projectBalance({
    is_available: true,
    secret: 'sk-xxx',
    balance_infos: [
      { currency: 'CNY', total_balance: '1.00', granted_balance: '0.10', topped_up_balance: '0.90', extra: 'nope' },
    ],
  });
  assert.deepEqual(Object.keys(out).sort(), ['balance_infos', 'is_available']);
  assert.equal(out.secret, undefined);
  assert.equal(out.balance_infos[0].extra, undefined);
  assert.equal(out.balance_infos[0].total_balance, '1.00');
  assert.ok(!JSON.stringify(out).includes('sk-xxx'));
});

check('isUsableKey rejects control characters and whitespace', () => {
  assert.equal(isUsableKey('sk-abc'), true);
  assert.equal(isUsableKey(''), false);
  assert.equal(isUsableKey('sk- a'), false);
  assert.equal(isUsableKey('sk-\nfoo'), false);
  assert.equal(isUsableKey(123), false);
});

// --- Summary ---------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
