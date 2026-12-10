/**
 * Client-half verification for the bottom status bar.
 *
 * Loads the browser bundle in a VM with a stubbed module loader and React, then
 * exercises the pure selection/formatting helpers through the bundle's test
 * seam plus the slot registration lifecycle through a fake Cordis context.
 * Run with: node test/client.test.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

function createHarness(options = {}) {
  let definition = null
  let testApi = null
  const timeouts = []
  const intervals = []

  const window = {
    __ModuleLoader__: {
      load(loaded) { definition = loaded },
    },
    setInterval(callback, ms) {
      const id = intervals.length + 1
      intervals.push({ id, callback, ms })
      return id
    },
    clearInterval(id) {
      const index = intervals.findIndex((entry) => entry.id === id)
      if (index >= 0) intervals.splice(index, 1)
    },
  }

  const sandbox = {
    window,
    console,
    fetch: options.fetch ?? (async () => ({ ok: false, status: 503, json: async () => ({ ok: false, error: 'test' }) })),
    setTimeout(callback, ms) {
      const id = timeouts.length + 1
      timeouts.push({ id, callback, ms })
      return id
    },
    clearTimeout(id) {
      const index = timeouts.findIndex((entry) => entry.id === id)
      if (index >= 0) timeouts.splice(index, 1)
    },
    __TOKEN_COST_MONITOR_TEST__(api) { testApi = api },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox)

  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useCallback: (callback) => callback,
  }
  const plugin = definition.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require(${id})`)
  })
  assert.equal(typeof testApi, 'object', 'client bundle did not expose its test helpers')
  return { plugin, sandbox, window, timeouts, intervals, testApi }
}

function makeCtx(options = {}) {
  const registrations = []
  const disposed = []
  const injects = new Map()
  const effects = []
  const slots = {
    inject(name, callback) {
      injects.set(name, callback)
      return () => injects.delete(name)
    },
    register(registration, component) {
      if (options.failBottom === true && registration.name === 'shell.bottom') {
        throw new Error('slot not declared')
      }
      registrations.push({ registration, component })
      return () => disposed.push(registration.id)
    },
    entries(name) {
      return options.bottomOccupied === true && name === 'shell.bottom' ? [{ id: 'other' }] : []
    },
  }
  const ctx = {
    slots,
    locale: {
      register: () => () => {},
      bind: () => (key) => key,
    },
    effect(callback) {
      const cleanup = callback()
      effects.push(cleanup)
      return () => {
        if (typeof cleanup === 'function') cleanup()
      }
    },
  }
  return { ctx, registrations, disposed, injects, effects }
}

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL  ${name}: ${error.message}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS  ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL  ${name}: ${error.message}`)
  }
}

/** Flatten the fake React tree into its text children. */
function collectText(node, out = []) {
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out)
    return out
  }
  if (node !== null && typeof node === 'object') collectText(node.children ?? [], out)
  return out
}

// --- Session isolation and switching ---------------------------------------

check('the bar follows main-view retention, not list order', () => {
  const { testApi } = createHarness()
  const list = {
    ids: ['a', 'b'],
    byId: {
      a: { retainedBy: { mainView: 0 } },
      b: { retainedBy: { mainView: 1 } },
    },
    projectionsBySession: {
      a: { values: { tokenCost: { total: 0.01, calls: 1, unpricedCalls: 0, lastModel: 'm1' } } },
      b: { values: { tokenCost: { total: 0.02, calls: 2, unpricedCalls: 0, lastModel: 'm2' } } },
    },
  }
  assert.equal(testApi.selectCurrentSession(list), 'b')
  assert.equal(testApi.selectSessionCost(list).cost.total, 0.02)
})

check('switching the main-view retention switches the cost', () => {
  const { testApi } = createHarness()
  const list = {
    ids: ['a', 'b'],
    byId: {
      a: { retainedBy: { mainView: 1 } },
      b: { retainedBy: { mainView: 0 } },
    },
    projectionsBySession: {
      a: { values: { tokenCost: { total: 0.01, calls: 1, unpricedCalls: 0 } } },
      b: { values: { tokenCost: { total: 0.09, calls: 9, unpricedCalls: 0 } } },
    },
  }
  assert.equal(testApi.selectCurrentSession(list), 'a')
  assert.equal(testApi.selectSessionCost(list).cost.total, 0.01)
  const switched = {
    ...list,
    byId: {
      a: { retainedBy: { mainView: 0 } },
      b: { retainedBy: { mainView: 1 } },
    },
  }
  assert.equal(testApi.selectCurrentSession(switched), 'b')
  assert.equal(testApi.selectSessionCost(switched).cost.total, 0.09)
})

check('no active conversation hides the cost instead of reusing another session', () => {
  const { testApi } = createHarness()
  const list = {
    ids: ['a', 'b'],
    byId: {
      a: { retainedBy: {} },
      b: { retainedBy: {} },
    },
    projectionsBySession: {
      b: { values: { tokenCost: { total: 9, calls: 9, unpricedCalls: 0 } } },
    },
  }
  assert.equal(testApi.selectCurrentSession(list), undefined)
  assert.equal(testApi.selectSessionCost(list).id, undefined)
  assert.equal(testApi.selectSessionCost(list).cost, undefined)
})

check('the active session without a projection never borrows another session', () => {
  const { testApi } = createHarness()
  const list = {
    ids: ['a', 'b'],
    byId: {
      a: { retainedBy: { mainView: 1 } },
      b: { retainedBy: { mainView: 0 } },
    },
    projectionsBySession: {
      b: { values: { tokenCost: { total: 9, calls: 9, unpricedCalls: 0 } } },
    },
  }
  const selected = testApi.selectSessionCost(list)
  assert.equal(selected.id, 'a')
  assert.equal(selected.cost, undefined)
})

// --- Formatting and unknown prices -----------------------------------------

check('configured cost is shown compactly', () => {
  const { testApi } = createHarness()
  const result = testApi.formatBarCost({ total: 0.036, calls: 2, unpricedCalls: 0 })
  assert.equal(result.kind, 'cost')
  assert.equal(result.text, '¥0.036')
  assert.equal(testApi.formatBarCost({ total: 0, unpricedCalls: 0 }).text, '¥0.00')
  assert.equal(testApi.formatBarCost({ total: 12.8, unpricedCalls: 0 }).text, '¥12.80')
})

check('an unknown model price is not turned into a number', () => {
  const { testApi } = createHarness()
  const unpriced = testApi.formatBarCost({ total: 0, unpricedCalls: 2 })
  assert.equal(unpriced.kind, 'unpriced')
  assert.equal(unpriced.text, null)
  const partial = testApi.formatBarCost({ total: 0.5, unpricedCalls: 1 })
  assert.equal(partial.kind, 'partial')
  assert.equal(partial.text, '¥0.5')
  assert.equal(testApi.formatBarCost(undefined), null)
})

check('balance amounts keep the reported precision', () => {
  const { testApi } = createHarness()
  assert.equal(testApi.formatAmount('12.80', 'CNY'), '¥12.80')
  assert.equal(testApi.formatAmount('1.00', 'USD'), '1.00 USD')
  assert.match(testApi.formatClock(1760000000000), /^\d{2}:\d{2}:\d{2}$/)
})

// --- Balance refresh failure ------------------------------------------------

await checkAsync('a failed refresh keeps the last good balance and marks it stale', async () => {
  let mode = 'ok'
  const { testApi, sandbox } = createHarness({
    fetch: async () => {
      if (mode === 'offline') throw new Error('offline')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          data: {
            is_available: true,
            balance_infos: [{
              currency: 'CNY',
              total_balance: '12.80',
              granted_balance: '0.10',
              topped_up_balance: '12.70',
            }],
          },
        }),
      }
    },
  })
  testApi.resetBalance()
  await testApi.refreshBalance()
  const first = testApi.getBalanceState()
  assert.equal(first.status, 'ready')
  assert.equal(first.data.total, '12.80')
  const fetchedAt = first.fetchedAt

  mode = 'offline'
  await testApi.refreshBalance()
  const second = testApi.getBalanceState()
  assert.equal(second.status, 'error')
  assert.equal(second.error, 'network')
  assert.equal(second.data.total, '12.80', 'last good payload must survive')
  assert.equal(second.fetchedAt, fetchedAt, 'the timestamp must not move on failure')
  assert.ok(second.failedAt > 0)

  // The bar's stale marker depends on data plus error, not on a cleared payload.
  assert.equal(second.data !== null && second.status === 'error', true)
  sandbox.fetch = async () => { throw new Error('stop') }
})

// --- Rendering -------------------------------------------------------------

await checkAsync('the bar renders the balance and the active session cost', async () => {
  const { testApi } = createHarness({
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        data: {
          is_available: true,
          balance_infos: [{
            currency: 'CNY',
            total_balance: '12.80',
            granted_balance: '0.10',
            topped_up_balance: '12.70',
          }],
        },
      }),
    }),
  })
  testApi.resetBalance()
  await testApi.refreshBalance()
  const tree = testApi.CostStatusBar({
    t: (key) => key,
    useSessions: () => ({
      id: 'session-a',
      cost: { total: 0.036, calls: 2, unpricedCalls: 0, lastModel: 'm1' },
    }),
  })
  const text = collectText(tree).join(' ')
  assert.ok(text.includes('¥12.80'), text)
  assert.ok(text.includes('¥0.036'), text)
  assert.ok(text.includes('bar.session'), text)
})

check('the bar omits the session chip without an active conversation', () => {
  const { testApi } = createHarness()
  const text = collectText(testApi.CostStatusBar({
    t: (key) => key,
    useSessions: () => ({ id: undefined, cost: undefined }),
  })).join(' ')
  assert.equal(text.includes('bar.session'), false)
  assert.equal(text.includes('bar.balance'), true)
})

// --- Credential boundary ----------------------------------------------------

check('the client bundle never names the API key or the upstream endpoint', () => {
  assert.equal(source.includes('DEEPSEEK_API_KEY'), false)
  assert.equal(source.includes('api.deepseek.com'), false)
  assert.equal(source.includes('Authorization'), false)
  assert.equal(source.includes('/token-cost-monitor/balance'), true)
})

// --- Registration and degradation ------------------------------------------

check('the bar registers once into shell.bottom and disposes cleanly', () => {
  const harness = createHarness()
  const env = makeCtx()
  harness.plugin.apply(env.ctx)
  assert.ok(env.injects.has('shell.bottom'))
  assert.ok(env.injects.has('conversation.view'))

  const disposeBar = env.injects.get('shell.bottom')()
  assert.equal(env.registrations.length, 1)
  assert.equal(env.registrations[0].registration.name, 'shell.bottom')
  assert.equal(env.registrations[0].registration.id, 'wallet-status')
  assert.equal(env.registrations[0].registration.order, 0)

  env.injects.get('conversation.view')()
  assert.equal(env.registrations.length, 1, 'the view must not duplicate the bar')

  disposeBar()
  assert.deepEqual(env.disposed, ['wallet-status'])
})

check('a host without shell.bottom falls back to the conversation view', () => {
  const harness = createHarness()
  const env = makeCtx()
  harness.plugin.apply(env.ctx)

  // The slot never appears: only the view inject callback runs.
  const cleanupView = env.injects.get('conversation.view')()
  assert.equal(env.registrations.length, 0)
  assert.equal(harness.timeouts.length, 1, 'the fallback waits one declaration window')

  harness.timeouts.shift().callback()
  assert.equal(env.registrations.length, 1)
  assert.equal(env.registrations[0].registration.name, 'conversation.view')
  assert.equal(env.registrations[0].registration.id, 'wallet')
  assert.equal(env.registrations[0].registration.order, 20)

  cleanupView()
  assert.deepEqual(env.disposed, ['wallet'])
})

check('a rejected shell.bottom registration also falls back', () => {
  const harness = createHarness()
  const env = makeCtx({ failBottom: true })
  harness.plugin.apply(env.ctx)
  env.injects.get('shell.bottom')()
  assert.equal(env.registrations.length, 0)

  const cleanupView = env.injects.get('conversation.view')()
  harness.timeouts.shift().callback()
  assert.equal(env.registrations.length, 1)
  assert.equal(env.registrations[0].registration.name, 'conversation.view')
  cleanupView()
})

check('an existing shell.bottom occupant is not shadowed', () => {
  const harness = createHarness()
  const env = makeCtx({ bottomOccupied: true })
  harness.plugin.apply(env.ctx)
  env.injects.get('shell.bottom')()
  assert.equal(env.registrations.length, 0, 'the shipped occupant must keep the cell')

  const cleanupView = env.injects.get('conversation.view')()
  harness.timeouts.shift().callback()
  assert.equal(env.registrations.length, 1)
  assert.equal(env.registrations[0].registration.name, 'conversation.view')
  cleanupView()
})

check('only one balance interval exists across consumers', () => {
  const harness = createHarness()
  const env = makeCtx()
  harness.plugin.apply(env.ctx)
  assert.equal(harness.intervals.length, 1)
  const cleanup = env.effects[env.effects.length - 1]
  cleanup()
  assert.equal(harness.intervals.length, 0)
})

// --- Summary ----------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
