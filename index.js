/**
 * Host half of the token-cost monitor.
 *
 * 1. Registers the `tokenCost` session projection: provider-reported usage is
 *    folded once per committed model attempt, kept per model, and priced with
 *    the plugin's configured table. Because the projection folds committed
 *    session events, retries never double-count (a same-turn-and-step sample
 *    replaces the previous one, and `llm/retry-started` opens a new attempt).
 * 2. Registers the on-demand `/token-cost-monitor/balance` route: the existing
 *    DeepSeek API key is resolved on the host (never sent to the client) and the
 *    official balance endpoint is queried. The route is read-only, loopback, and
 *    served without CORS headers; only the projected balance fields are
 *    returned, and the outbound request refuses redirects so the bearer token
 *    can never be forwarded to another origin.
 */

export const name = 'token-cost-monitor';

/** The projection registry is required; without it the plugin stays pending. */
export const inject = ['sessionProjections'];

/** A token count: a non-negative safe integer; anything else is ignored. */
function isCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The runtime projection contract only needs `{ parse }` (see the registry's
 * `ErasedDefinition`), so these passthrough schemas avoid a `zod` dependency
 * while still satisfying registration.
 */
const PASS = { parse: (value) => value };

/** Recent per-call rows kept in the projection state; totals stay unbounded. */
const MAX_CALLS = 50;

/**
 * Example per-token prices in CNY. They are deliberately overridable through
 * the plugin row's `config.prices` (the profile patch replaces this object);
 * a model absent here is reported as "价格未配置" instead of a fabricated cost.
 */
const DEFAULT_PRICES = {
  'deepseek-v4-pro': { input: 0.000002, output: 0.000008, cacheRead: 0.0000005, cacheWrite: 0 },
  'deepseek-flash': { input: 0.000001, output: 0.000004, cacheRead: 0.0000002, cacheWrite: 0 },
};

/** Projection registration plus the optional balance route. */
export async function apply(ctx, config) {
  const prices = normalizePrices(config);

  await ctx.sessionProjections.register({
    key: 'tokenCost',
    // v2 adds the per-call `time` field; invalidating v1 checkpoints rebuilds
    // the state from the session log so existing calls get their times too.
    stateVersion: 2,
    stateSchema: STATE_SCHEMA,
    init: () => ({ byModel: {}, calls: [], last: null, lastModel: null }),
    apply: fold,
    wire: { viewSchema: PASS, view: makeView(prices), summary: false },
  });

  // Optional: compositions without the browser web server keep the projection.
  ctx.inject(['webServer'], (scope) => scope.webServer.register({
    kind: 'exact',
    path: '/token-cost-monitor/balance',
    resource: (request) => balanceResource(ctx, request),
  }));
}

// --- Pricing ---------------------------------------------------------------

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizePrices(config) {
  const raw = config?.prices;
  const source = raw !== null && typeof raw === 'object' && Object.keys(raw).length > 0
    ? raw
    : DEFAULT_PRICES;
  const prices = {};
  for (const [model, entry] of Object.entries(source)) {
    if (entry === null || typeof entry !== 'object') continue;
    prices[model] = {
      input: numberOr(entry.input, 0),
      output: numberOr(entry.output, 0),
      cacheRead: numberOr(entry.cacheRead, 0),
      cacheWrite: numberOr(entry.cacheWrite, 0),
    };
  }
  return prices;
}

function costOf(bucket, price) {
  return bucket.inputTokens * price.input
    + bucket.outputTokens * price.output
    + bucket.cacheReadTokens * price.cacheRead
    + bucket.cacheWriteTokens * price.cacheWrite;
}

// --- State validation ------------------------------------------------------
// A persisted checkpoint is a fold shortcut, never authoritative. It is
// normalized here so a malformed row can never crash the drive or leak into
// the client view.

function normalizeBucket(value) {
  if (value === null || typeof value !== 'object') {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 };
  }
  return {
    inputTokens: numberOr(value.inputTokens, 0),
    outputTokens: numberOr(value.outputTokens, 0),
    cacheReadTokens: numberOr(value.cacheReadTokens, 0),
    cacheWriteTokens: numberOr(value.cacheWriteTokens, 0),
    calls: numberOr(value.calls, 0),
  };
}

function parseState(value) {
  if (value === null || typeof value !== 'object') {
    return { byModel: {}, calls: [], last: null, lastModel: null };
  }
  const byModel = {};
  const rawByModel = value.byModel !== null && typeof value.byModel === 'object' ? value.byModel : {};
  for (const [model, bucket] of Object.entries(rawByModel)) {
    byModel[model] = normalizeBucket(bucket);
  }
  const calls = [];
  const rawCalls = Array.isArray(value.calls) ? value.calls.slice(-MAX_CALLS) : [];
  for (const call of rawCalls) {
    if (call === null || typeof call !== 'object') continue;
    calls.push({
      time: typeof call.time === 'number' && Number.isFinite(call.time) ? call.time : undefined,
      provider: typeof call.provider === 'string' ? call.provider : 'unknown',
      model: typeof call.model === 'string' ? call.model : 'unknown',
      inputTokens: numberOr(call.inputTokens, 0),
      outputTokens: numberOr(call.outputTokens, 0),
      cacheReadTokens: numberOr(call.cacheReadTokens, 0),
      cacheWriteTokens: numberOr(call.cacheWriteTokens, 0),
    });
  }
  const last = value.last !== null && typeof value.last === 'object'
    && typeof value.last.turn === 'number' && typeof value.last.step === 'number'
    ? { turn: value.last.turn, step: value.last.step }
    : null;
  const lastModel = value.lastModel !== null && typeof value.lastModel === 'object'
    && typeof value.lastModel.provider === 'string' && typeof value.lastModel.model === 'string'
    ? { provider: value.lastModel.provider, model: value.lastModel.model }
    : null;
  return { byModel, calls, last, lastModel };
}

const STATE_SCHEMA = { parse: parseState };

// --- Usage fold ------------------------------------------------------------

function routeOf(event) {
  const source = event.data?.message?.source;
  if (source !== null && typeof source === 'object'
    && typeof source.provider === 'string' && source.provider.length > 0
    && typeof source.model === 'string' && source.model.length > 0) {
    return { provider: source.provider, model: source.model };
  }
  return undefined;
}

/**
 * The last provider-reported `usage` chunk of one compact Assistant stream.
 * The durable stream is a record list; usage is a raw `chunk` record, so the
 * scan runs backwards and stops at the first hit.
 * @param {unknown} stream
 * @returns {{ inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number } | undefined}
 */
function lastUsageFromStream(stream) {
  if (!Array.isArray(stream)) return undefined;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (record !== null && typeof record === 'object'
      && record.type === 'chunk'
      && record.chunk !== null && typeof record.chunk === 'object'
      && record.chunk.type === 'usage'
      && record.chunk.usage !== undefined) {
      return record.chunk.usage;
    }
  }
  return undefined;
}

/**
 * The durable usage one attempt reports. `assistant/message` prefers its
 * explicit `usage` field and otherwise reads the last `usage` chunk of the
 * embedded stream; `assistant/attempt` reports through the stream only.
 * @param {any} event
 */
function usageOf(event) {
  if (event.type === 'assistant/message' && event.data.usage !== undefined) return event.data.usage;
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined;
  return lastUsageFromStream(event.data.stream);
}

function bucketsOf(usage) {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
  };
}

function negate(bucket) {
  return {
    inputTokens: -bucket.inputTokens,
    outputTokens: -bucket.outputTokens,
    cacheReadTokens: -bucket.cacheReadTokens,
    cacheWriteTokens: -bucket.cacheWriteTokens,
  };
}

function addModel(byModel, model, delta, callDelta) {
  const current = byModel[model] ?? {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0,
  };
  const next = {
    inputTokens: current.inputTokens + delta.inputTokens,
    outputTokens: current.outputTokens + delta.outputTokens,
    cacheReadTokens: current.cacheReadTokens + delta.cacheReadTokens,
    cacheWriteTokens: current.cacheWriteTokens + delta.cacheWriteTokens,
    calls: current.calls + callDelta,
  };
  if (next.inputTokens === 0 && next.outputTokens === 0 && next.cacheReadTokens === 0
    && next.cacheWriteTokens === 0 && next.calls === 0) {
    const { [model]: _removed, ...rest } = byModel;
    return rest;
  }
  return { ...byModel, [model]: next };
}

/**
 * Pure transition. Every billed attempt contributes one call; a retry opens a
 * new attempt, and a second sample for the same attempt replaces the first.
 * @param {any} state
 * @param {any} event
 * @returns {any} the next state, or the same reference when irrelevant
 */
function fold(state, event) {
  if (event.type === 'llm/retry-started') {
    const { turn, step } = event.data;
    return state.last !== null && state.last.turn === turn && state.last.step === step
      ? { ...state, last: null }
      : state;
  }
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return state;

  const usage = usageOf(event);
  if (usage === undefined) return state;
  if (!isCount(usage.inputTokens) || !isCount(usage.outputTokens)) return state;
  if (usage.cacheReadTokens !== undefined && !isCount(usage.cacheReadTokens)) return state;
  if (usage.cacheWriteTokens !== undefined && !isCount(usage.cacheWriteTokens)) return state;

  const { turn, step } = event.data;
  const route = routeOf(event) ?? state.lastModel ?? { provider: 'unknown', model: 'unknown' };
  const buckets = bucketsOf(usage);
  const callTime = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : undefined;
  const sameAttempt = state.last !== null && state.last.turn === turn && state.last.step === step;

  const calls = state.calls.slice();
  let byModel = state.byModel;

  if (sameAttempt && calls.length > 0) {
    const previous = calls[calls.length - 1];
    byModel = addModel(byModel, previous.model, negate(previous), 0);
    calls[calls.length - 1] = { time: callTime, provider: route.provider, model: route.model, ...buckets };
  } else {
    calls.push({ time: callTime, provider: route.provider, model: route.model, ...buckets });
    if (calls.length > MAX_CALLS) calls.splice(0, calls.length - MAX_CALLS);
  }
  byModel = addModel(byModel, route.model, buckets, sameAttempt ? 0 : 1);

  return { byModel, calls, last: { turn, step }, lastModel: route };
}

// --- Client view -----------------------------------------------------------

/**
 * Build the wire view. Cost is computed here from the current price table, so
 * a price change never needs a state migration: the usage state is
 * price-independent. The view caches by state reference, which keeps the
 * registry's `Object.is` publication gate quiet across unrelated events.
 * @param {Record<string, { input: number, output: number, cacheRead: number, cacheWrite: number }>} prices
 */
function makeView(prices) {
  let cachedState = null;
  let cachedView = null;

  return function view(state) {
    if (state === cachedState) return cachedView;

    const byModel = state !== null && typeof state === 'object'
      && state.byModel !== null && typeof state.byModel === 'object'
      ? state.byModel
      : {};
    const rawCalls = state !== null && typeof state === 'object' && Array.isArray(state.calls)
      ? state.calls
      : [];
    const lastModel = state !== null && typeof state === 'object'
      && state.lastModel !== null && typeof state.lastModel === 'object'
      && typeof state.lastModel.model === 'string'
      ? state.lastModel.model
      : null;

    const models = [];
    let total = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheTokens = 0;
    let calls = 0;
    let unpricedCalls = 0;

    for (const [model, rawBucket] of Object.entries(byModel)) {
      const bucket = normalizeBucket(rawBucket);
      const price = prices[model];
      const priced = price !== undefined;
      const cost = priced ? costOf(bucket, price) : null;
      if (priced) total += cost;
      else unpricedCalls += bucket.calls;
      inputTokens += bucket.inputTokens;
      outputTokens += bucket.outputTokens;
      cacheTokens += bucket.cacheReadTokens + bucket.cacheWriteTokens;
      calls += bucket.calls;
      models.push({
        model,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cacheTokens: bucket.cacheReadTokens + bucket.cacheWriteTokens,
        calls: bucket.calls,
        cost,
        priced,
      });
    }

    const recentCalls = rawCalls.map((rawCall) => {
      const call = normalizeBucket(rawCall);
      const model = rawCall !== null && typeof rawCall === 'object' && typeof rawCall.model === 'string'
        ? rawCall.model
        : 'unknown';
      const price = prices[model];
      const priced = price !== undefined;
      return {
        time: rawCall !== null && typeof rawCall === 'object' && typeof rawCall.time === 'number'
          ? rawCall.time
          : undefined,
        model,
        inputTokens: call.inputTokens,
        outputTokens: call.outputTokens,
        cacheTokens: call.cacheReadTokens + call.cacheWriteTokens,
        cost: priced ? costOf(call, price) : null,
        priced,
      };
    });

    const result = {
      total,
      inputTokens,
      outputTokens,
      cacheTokens,
      calls,
      unpricedCalls,
      models,
      recentCalls,
      lastModel,
    };

    cachedState = state;
    cachedView = result;
    return result;
  };
}

// --- Balance route ---------------------------------------------------------

function json(value, status) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * Keep only the balance fields the UI needs; an unexpected upstream field is
 * never forwarded. Strings are preserved verbatim (the official endpoint
 * reports decimal strings).
 * @param {unknown} data
 */
function projectBalance(data) {
  const infos = data !== null && typeof data === 'object' && Array.isArray(data.balance_infos)
    ? data.balance_infos
    : [];
  const balanceInfos = [];
  for (const entry of infos) {
    if (entry === null || typeof entry !== 'object') continue;
    balanceInfos.push({
      currency: typeof entry.currency === 'string' ? entry.currency : '',
      total_balance: typeof entry.total_balance === 'string' ? entry.total_balance : '',
      granted_balance: typeof entry.granted_balance === 'string' ? entry.granted_balance : '',
      topped_up_balance: typeof entry.topped_up_balance === 'string' ? entry.topped_up_balance : '',
    });
  }
  return {
    is_available: data !== null && typeof data === 'object' && data.is_available === true,
    balance_infos: balanceInfos,
  };
}

/** A key must be a non-empty printable string (no control characters or whitespace). */
function isUsableKey(key) {
  return typeof key === 'string' && key.length > 0 && !/[\u0000-\u001f\u007f\s]/.test(key);
}

/**
 * Read-only balance endpoint. The API key stays on the host; only the balance
 * payload reaches the browser. The outbound request refuses redirects, so the
 * bearer token cannot be replayed to another origin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Request} request
 */
async function balanceResource(ctx, request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'method-not-allowed' }, 405);
  }

  const credentials = ctx.get('credentials');
  if (credentials === undefined) return json({ error: 'credentials-unavailable' }, 503);

  let key;
  try {
    key = (await credentials.resolve('DEEPSEEK_API_KEY'))?.value;
  } catch (_error) {
    return json({ error: 'credentials-read-failed' }, 500);
  }
  if (key === undefined || key.length === 0) return json({ error: 'missing-api-key' }, 401);
  if (!isUsableKey(key)) return json({ error: 'invalid-api-key' }, 400);

  let response;
  try {
    response = await fetch('https://api.deepseek.com/user/balance', {
      method: 'GET',
      // Never follow a redirect with the Authorization header attached.
      redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    });
  } catch (_error) {
    return json({ error: 'network' }, 502);
  }

  if (!response.ok) return json({ error: `http-${response.status}` }, 502);

  let data;
  try {
    data = await response.json();
  } catch (_error) {
    return json({ error: 'invalid-response' }, 502);
  }

  return json({ ok: true, data: projectBalance(data) }, 200);
}

// Pure helpers exported for the verification script; the plugin loader only
// consumes `name`, `inject`, and `apply`.
export {
  fold,
  makeView,
  normalizePrices,
  parseState,
  projectBalance,
  isUsableKey,
  costOf,
};
