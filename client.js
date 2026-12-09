/**
 * Client half of the token-cost monitor.
 *
 * Contributes one DSH session view (`conversation.view`) beside Chat and
 * Trajectory: the tab opens a dashboard with the account balance and the
 * current conversation's accumulated cost side by side, and the per-call
 * detail below them. It is a session-scoped view, so switching sessions
 * switches the figures with it.
 *
 * Real data:
 * - cost comes from the host `tokenCost` session projection via `useProjection`;
 * - balance is fetched from the loopback-only host route on mount and on
 *   manual refresh (never on every render, never with the API key in the page).
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-token-cost-monitor',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'token-cost-monitor';

    // --- Locale ---------------------------------------------------------

    const zh = {
      'view.wallet': '余额',
      'view.title': '余额与费用',
      'panel.refresh': '刷新',
      'panel.balance.title': '账户余额',
      'panel.balance.total': '总余额',
      'panel.balance.topUp': '充值余额',
      'panel.balance.granted': '赠送余额',
      'panel.balance.currency': '币种',
      'panel.balance.updatedAt': '更新',
      'panel.balance.loading': '正在查询余额…',
      'panel.balance.error': '余额查询失败：{error}',
      'panel.balance.refreshing': '刷新中…',
      'panel.session.title': '当前对话',
      'panel.session.cost': '累计费用',
      'panel.session.input': '输入 Token',
      'panel.session.output': '输出 Token',
      'panel.session.cache': '缓存 Token',
      'panel.session.model': '模型',
      'panel.session.calls': '调用',
      'panel.session.unavailable': '暂无带 usage 的模型调用',
      'panel.session.partialUnpriced': '部分模型价格未配置，累计费用仅含已配置模型',
      'panel.calls.title': '费用明细',
      'panel.calls.time': '时间',
      'panel.calls.model': '模型',
      'panel.calls.input': '输入',
      'panel.calls.output': '输出',
      'panel.calls.cache': '缓存',
      'panel.calls.cost': '费用',
      'panel.empty': '暂无调用记录',
      'panel.unpriced': '价格未配置',
    };

    const en = {
      'view.wallet': 'Balance',
      'view.title': 'Balance & cost',
      'panel.refresh': 'Refresh',
      'panel.balance.title': 'Account balance',
      'panel.balance.total': 'Total',
      'panel.balance.topUp': 'Topped up',
      'panel.balance.granted': 'Granted',
      'panel.balance.currency': 'Currency',
      'panel.balance.updatedAt': 'Updated',
      'panel.balance.loading': 'Loading balance…',
      'panel.balance.error': 'Balance query failed: {error}',
      'panel.balance.refreshing': 'Refreshing…',
      'panel.session.title': 'This conversation',
      'panel.session.cost': 'Accumulated cost',
      'panel.session.input': 'Input tokens',
      'panel.session.output': 'Output tokens',
      'panel.session.cache': 'Cached tokens',
      'panel.session.model': 'Model',
      'panel.session.calls': 'Calls',
      'panel.session.unavailable': 'No billed model calls yet',
      'panel.session.partialUnpriced': 'Some models have no configured price; the total covers priced models only',
      'panel.calls.title': 'Call detail',
      'panel.calls.time': 'Time',
      'panel.calls.model': 'Model',
      'panel.calls.input': 'In',
      'panel.calls.output': 'Out',
      'panel.calls.cache': 'Cached',
      'panel.calls.cost': 'Cost',
      'panel.empty': 'No calls yet',
      'panel.unpriced': 'Not set',
    };

    // --- Formatting ------------------------------------------------------

    function formatCount(value) {
      return typeof value === 'number' ? value.toLocaleString('en-US') : String(value);
    }

    function formatCost(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      if (value === 0) return '¥0.0000';
      return `¥${value.toFixed(4)}`;
    }

    function formatAmount(value, currency) {
      const text = typeof value === 'string' ? value : String(value ?? '');
      return currency === 'CNY' ? `¥${text}` : `${text} ${currency}`;
    }

    function formatTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
      const date = new Date(ms);
      if (Number.isNaN(date.getTime())) return '—';
      const pad = (value) => String(value).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
        + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    }

    // --- Balance fetch (module-level cache) -----------------------------

    // Shared across session switches so remounting the view never refetches.
    let balanceCache = null;

    function normalizeBalance(data) {
      const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : [];
      const info = infos.find((entry) => entry !== null && typeof entry === 'object' && entry.currency === 'CNY')
        ?? infos[0]
        ?? null;
      return {
        isAvailable: data?.is_available === true,
        currency: info?.currency ?? 'CNY',
        total: info?.total_balance ?? '—',
        granted: info?.granted_balance ?? '—',
        toppedUp: info?.topped_up_balance ?? '—',
      };
    }

    function useBalance() {
      const [state, setState] = React.useState(() => balanceCache === null
        ? { status: 'idle', data: null, error: null, fetchedAt: null }
        : { status: 'ready', data: balanceCache.data, error: null, fetchedAt: balanceCache.fetchedAt });

      const load = React.useCallback(async () => {
        setState((previous) => ({ ...previous, status: 'loading' }));
        try {
          const response = await fetch('/token-cost-monitor/balance', {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
          });
          let body = null;
          try { body = await response.json(); } catch (_error) { body = null; }
          if (!response.ok || body === null || body.ok !== true) {
            const error = body !== null && typeof body === 'object' && typeof body.error === 'string'
              ? body.error
              : `http-${response.status}`;
            setState({ status: 'error', data: null, error, fetchedAt: Date.now() });
            return;
          }
          const data = normalizeBalance(body.data);
          balanceCache = { data, fetchedAt: Date.now() };
          setState({ status: 'ready', data, error: null, fetchedAt: Date.now() });
        } catch (_error) {
          setState({ status: 'error', data: null, error: 'network', fetchedAt: Date.now() });
        }
      }, []);

      React.useEffect(() => {
        if (balanceCache === null) void load();
      }, [load]);

      return { ...state, refresh: load };
    }

    // --- Line icons (original artwork) ---------------------------------

    function svg(children, size) {
      const px = size === undefined ? 16 : size;
      return h('svg', {
        viewBox: '0 0 24 24',
        width: px,
        height: px,
        fill: 'none',
        'aria-hidden': true,
        focusable: false,
      }, children);
    }

    const stroke = { stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' };

    function walletIcon(size) {
      return svg([
        h('rect', { x: 3.25, y: 6.5, width: 17.5, height: 13, rx: 2.5, ...stroke }),
        h('path', { d: 'M3.25 10.5h17.5', ...stroke }),
        h('path', { d: 'M20.75 13.5h-3.25a2 2 0 0 1 0-4h3.25', ...stroke }),
        h('circle', { cx: 17.25, cy: 11.5, r: 0.8, fill: 'currentColor' }),
      ], size);
    }

    function coinsIcon(size) {
      return svg([
        h('circle', { cx: 9, cy: 9, r: 5.5, ...stroke }),
        h('path', { d: 'M14.5 6a5.5 5.5 0 0 1 0 11', ...stroke }),
        h('path', { d: 'M9 6.5v5M6.5 9h5', ...stroke }),
      ], size);
    }

    function chartIcon(size) {
      return svg([
        h('path', { d: 'M4 19V5M4 19h16', ...stroke }),
        h('path', { d: 'M7.5 15l3-3.5 3 2 4.5-5', ...stroke }),
      ], size);
    }

    function listIcon(size) {
      return svg([
        h('path', { d: 'M8 6h12M8 12h12M8 18h12', ...stroke }),
        h('circle', { cx: 4, cy: 6, r: 1, fill: 'currentColor' }),
        h('circle', { cx: 4, cy: 12, r: 1, fill: 'currentColor' }),
        h('circle', { cx: 4, cy: 18, r: 1, fill: 'currentColor' }),
      ], size);
    }

    function arrowUpIcon(size) {
      return svg([
        h('path', { d: 'M12 19V5M6.5 10.5L12 5l5.5 5.5', ...stroke }),
      ], size);
    }

    function arrowDownIcon(size) {
      return svg([
        h('path', { d: 'M12 5v14M6.5 13.5L12 19l5.5-5.5', ...stroke }),
      ], size);
    }

    function dbIcon(size) {
      return svg([
        h('ellipse', { cx: 12, cy: 6, rx: 7, ry: 3, ...stroke }),
        h('path', { d: 'M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6', ...stroke }),
        h('path', { d: 'M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3', ...stroke }),
      ], size);
    }

    function refreshIcon(size) {
      return svg([
        h('path', { d: 'M20 12a8 8 0 1 1-2.34-5.66', ...stroke }),
        h('path', { d: 'M20 4v5h-5', ...stroke }),
      ], size);
    }

    // --- Building blocks -------------------------------------------------

    function tokenRow(icon, label, value) {
      return h('div', { className: 'wcm-tokenRow' },
        h('span', { className: 'wcm-metricLabel' }, icon(13), label),
        h('span', { className: 'wcm-metricValue' }, value),
      );
    }

    function metric(label, value) {
      return h('div', { className: 'wcm-metric' },
        h('div', { className: 'wcm-metricLabel' }, label),
        h('div', { className: 'wcm-metricValue' }, value),
      );
    }

    function CallTable(props) {
      const t = props.t;
      const calls = props.calls;
      if (calls.length === 0) {
        return h('div', { className: 'wcm-empty' }, t('panel.empty'));
      }
      return h('table', { className: 'wcm-table' },
        h('thead', null,
          h('tr', null,
            h('th', null, t('panel.calls.time')),
            h('th', null, t('panel.calls.model')),
            h('th', null, t('panel.calls.input')),
            h('th', null, t('panel.calls.output')),
            h('th', null, t('panel.calls.cache')),
            h('th', null, t('panel.calls.cost')),
          ),
        ),
        h('tbody', null, calls.map((call, index) =>
          h('tr', { key: index },
            h('td', { className: 'wcm-time' }, formatTime(call.time)),
            h('td', { className: 'wcm-model' }, call.model),
            h('td', null, formatCount(call.inputTokens)),
            h('td', null, formatCount(call.outputTokens)),
            h('td', null, formatCount(call.cacheTokens)),
            h('td', { className: 'wcm-cost' }, call.priced ? formatCost(call.cost) : t('panel.unpriced')),
          ))),
      );
    }

    // --- The session view ----------------------------------------------

    function WalletView(props) {
      const t = props.t;
      const useProjection = props.useProjection ?? (() => undefined);
      const cost = useProjection('tokenCost');
      const balance = useBalance();
      const viewRef = React.useRef(null);

      // The conversation shell reuses one scrollport across views; start this
      // view at the top instead of where the previous view left it.
      React.useEffect(() => {
        const element = viewRef.current;
        if (element === null) return;
        let node = element;
        let depth = 0;
        while (node !== null && depth < 10) {
          if (node.scrollTop > 0) node.scrollTop = 0;
          node = node.parentElement;
          depth += 1;
        }
      }, []);

      const balanceReady = balance.status === 'ready' && balance.data !== null;
      const balanceTotal = balanceReady ? formatAmount(balance.data.total, balance.data.currency) : '—';
      const balanceCurrency = balanceReady ? balance.data.currency : '—';
      const balanceUpdated = balanceReady && balance.fetchedAt !== null
        ? new Date(balance.fetchedAt).toLocaleString()
        : '—';

      const costValue = cost === undefined ? null : cost;
      const costTotal = costValue === null
        ? '—'
        : costValue.unpricedCalls > 0 && costValue.total === 0
          ? t('panel.unpriced')
          : formatCost(costValue.total) ?? '—';

      return h('div', { ref: viewRef, className: 'wcm-view' },
        h('style', null, CSS),
        h('div', { className: 'wcm-viewInner' },
          h('header', { className: 'wcm-viewHeader' },
            h('div', { className: 'wcm-viewTitle' }, walletIcon(20), t('view.title')),
            h('button', {
              type: 'button',
              className: 'wcm-refresh',
              disabled: balance.status === 'loading',
              onClick: () => { void balance.refresh(); },
            },
              refreshIcon(14),
              balance.status === 'loading' ? t('panel.balance.refreshing') : t('panel.refresh'),
            ),
          ),

          h('div', { className: 'wcm-grid' },
            // --- account balance ---
            h('section', { className: 'wcm-card' },
              h('div', { className: 'wcm-cardHead' }, coinsIcon(16), t('panel.balance.title')),
              h('div', { className: 'wcm-hero' },
                h('div', { className: 'wcm-heroValue' }, balanceTotal),
                h('div', { className: 'wcm-heroLabel' }, t('panel.balance.total')),
              ),
              h('div', { className: 'wcm-divider', 'aria-hidden': true }),
              balanceReady
                ? h('div', { className: 'wcm-metrics' },
                  metric(t('panel.balance.topUp'), formatAmount(balance.data.toppedUp, balance.data.currency)),
                  metric(t('panel.balance.granted'), formatAmount(balance.data.granted, balance.data.currency)),
                )
                : h('div', { className: balance.status === 'error' ? 'wcm-error' : 'wcm-note' },
                  balance.status === 'error'
                    ? t('panel.balance.error', { error: balance.error ?? 'unknown' })
                    : t('panel.balance.loading')),
              h('div', { className: 'wcm-foot' },
                h('span', { className: 'wcm-footText' }, `${t('panel.balance.currency')} ${balanceCurrency}`),
                h('span', { className: 'wcm-footText' }, `${t('panel.balance.updatedAt')} ${balanceUpdated}`),
              ),
            ),

            // --- current conversation ---
            h('section', { className: 'wcm-card' },
              h('div', { className: 'wcm-cardHead' }, chartIcon(16), t('panel.session.title')),
              h('div', { className: 'wcm-hero' },
                h('div', { className: 'wcm-heroValue' }, costTotal),
                h('div', { className: 'wcm-heroLabel' }, t('panel.session.cost')),
              ),
              h('div', { className: 'wcm-divider', 'aria-hidden': true }),
              costValue === null
                ? h('div', { className: 'wcm-note' }, t('panel.session.unavailable'))
                : h('div', { className: 'wcm-tokenRows' },
                  tokenRow(arrowUpIcon, t('panel.session.input'), formatCount(costValue.inputTokens)),
                  tokenRow(arrowDownIcon, t('panel.session.output'), formatCount(costValue.outputTokens)),
                  tokenRow(dbIcon, t('panel.session.cache'), formatCount(costValue.cacheTokens)),
                ),
              costValue !== null && costValue.unpricedCalls > 0
                ? h('div', { className: 'wcm-note' }, t('panel.session.partialUnpriced'))
                : null,
              h('div', { className: 'wcm-foot' },
                h('span', { className: 'wcm-footText' }, `${t('panel.session.model')} ${costValue?.lastModel ?? '—'}`),
                h('span', { className: 'wcm-footText' }, `${t('panel.session.calls')} ${costValue?.calls ?? 0}`),
              ),
            ),
          ),

          // --- per-call detail, full width below the two cards ---
          h('section', { className: 'wcm-card' },
            h('div', { className: 'wcm-cardHead' }, listIcon(16), t('panel.calls.title')),
            h(CallTable, { t: t, calls: costValue === null ? [] : costValue.recentCalls }),
          ),
        ),
      );
    }

    // --- Styles ---------------------------------------------------------
    // Uses the same alias tokens and type scale as the shipped conversation
    // surfaces so the view reads as part of the product.

    const CSS = `
.wcm-view {
  box-sizing: border-box;
  height: 100%;
  overflow-y: auto;
  padding: 32px 24px 48px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.wcm-viewInner {
  max-width: 980px;
  margin: 0 auto;
  display: grid;
  gap: 20px;
}
.wcm-viewHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.wcm-viewTitle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 18px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.wcm-viewTitle svg { width: 20px; height: 20px; flex: none; }

.wcm-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}
@media (max-width: 760px) {
  .wcm-grid { grid-template-columns: 1fr; }
}

.wcm-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  padding: 20px;
  background: var(--dsw-alias-card-fill, transparent);
}
.wcm-cardHead {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  font-size: 13px;
}
.wcm-cardHead svg { width: 16px; height: 16px; flex: none; color: var(--dsw-alias-label-tertiary); }

.wcm-hero {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 2px;
}
.wcm-heroValue {
  font-size: 28px;
  line-height: 34px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}
.wcm-heroLabel {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.wcm-divider {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.wcm-metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 16px;
}
.wcm-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.wcm-metricLabel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.wcm-metricLabel svg { width: 13px; height: 13px; flex: none; }
.wcm-metricValue {
  font-size: 14px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wcm-tokenRows {
  display: grid;
  gap: 8px;
}
.wcm-tokenRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.wcm-tokenRow .wcm-metricValue { text-align: right; }

.wcm-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: auto;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.wcm-footText {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wcm-refresh {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  padding: 6px 12px;
  border-radius: var(--dsw-radius-sm);
}
.wcm-refresh:disabled { cursor: default; opacity: 0.6; }
@media (hover: hover) {
  .wcm-refresh:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.wcm-refresh svg { width: 14px; height: 14px; flex: none; }

.wcm-table {
  width: 100%;
  border-collapse: collapse;
  color: var(--dsw-alias-label-tertiary);
}
.wcm-table th {
  padding: 0 0 8px;
  font-weight: 400;
  text-align: left;
  color: var(--dsw-alias-label-tertiary);
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.wcm-table th:not(:first-child),
.wcm-table td:not(:first-child) { text-align: right; }
.wcm-table td {
  padding: 7px 0;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.wcm-table tbody tr { border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
.wcm-table tbody tr:last-child { border-bottom: 0; }
@media (hover: hover) {
  .wcm-table tbody tr:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
.wcm-model { white-space: nowrap; }
.wcm-time { white-space: nowrap; color: var(--dsw-alias-label-tertiary); }
.wcm-cost { font-weight: 500; }
.wcm-empty { color: var(--dsw-alias-label-tertiary); }
.wcm-note { color: var(--dsw-alias-label-tertiary); }
.wcm-error { color: var(--dsw-alias-state-error-primary, #d05050); }
`;

    // --- Plugin entry ----------------------------------------------------

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'token-cost-monitor: dictionaries',
        );
        const t = ctx.locale.bind(NS);
        // One session view beside Chat (order 0) and Trajectory (order 10).
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'wallet',
          order: 20,
          locale: NS,
          label: () => t('view.wallet'),
        }, WalletView));
      },
    };
  },
});
