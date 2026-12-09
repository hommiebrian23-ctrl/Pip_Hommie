/**
 * ============================================================================
 * PIPTRADER AI — PER-ACCOUNT PERFORMANCE & TRADE REPORT (performanceReport.js)
 * ============================================================================
 * Scoped strictly to the currently logged-in MT5 accountId.
 * - Fetches closed trades from GET /v1/accounts/{accountId}/history and merges
 *   with locally recorded EA closed trades for that accountId.
 * - Filter periods: Day (Today), Week (7D), Month (30D), Year (365D).
 * - KPI cards in native currency: Net Profit, Win Rate %, Wins vs Losses,
 *   Gross Profit, Gross Loss, Profit Factor.
 * - 2 responsive SVG charts:
 *     1) Win Rate & Loss Breakdown Donut + Comparison Bar
 *     2) Cumulative Profit & Equity Curve
 * - Download CSV Report & Share Report (navigator.share / Android shareText / Clipboard).
 * ============================================================================
 */
(function initPerformanceReport() {
    'use strict';

    var activePeriod = 'week'; // 'day' | 'week' | 'month' | 'year'
    var cachedAccountId = '';
    var cachedTrades = [];
    var isLoading = false;
    var lastError = '';

    var PERIOD_META = {
        day: { label: 'Today', shortLabel: 'Day', days: 1 },
        week: { label: 'Last 7 Days', shortLabel: 'Week', days: 7 },
        month: { label: 'Last 30 Days', shortLabel: 'Month', days: 30 },
        year: { label: 'Last 365 Days', shortLabel: 'Year', days: 365 }
    };

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getActiveSessionInfo() {
        var adapter = window.PipTraderBrokerAdapter;
        var cfg = window.PipTraderConfig;
        var conn = adapter && typeof adapter.getConnectionInfo === 'function' ? adapter.getConnectionInfo() : null;
        var saved = cfg && typeof cfg.getSavedSession === 'function' ? cfg.getSavedSession() : null;
        var accountId = (conn && conn.accountId) || (saved && saved.accountId) || '';
        if (!accountId) return null;
        var currency = (conn && conn.currency) || window.PipTraderAccountCurrency || 'USD';
        var sym = (conn && conn.currencySymbol) || window.PipTraderCurrencySymbol || '$';
        var server = (conn && conn.server) || (saved && saved.server) || 'MT5';
        var masked = (conn && conn.maskedLogin) || (saved && saved.maskedLogin) || '';
        return {
            accountId: accountId,
            server: server,
            maskedLogin: masked,
            label: server + (masked ? (' (' + masked + ')') : ''),
            currency: currency,
            currencySymbol: sym,
            balance: conn && isFinite(Number(conn.balance)) ? Number(conn.balance) : 0,
            equity: conn && isFinite(Number(conn.equity)) ? Number(conn.equity) : 0
        };
    }

    function readLocalAccountTrades(accountId) {
        if (!accountId) return [];
        try {
            var raw = localStorage.getItem('piptrader_closed_trades_' + String(accountId));
            var arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (_) {
            return [];
        }
    }

    function mergeAndDedupeTrades(remoteList, localList) {
        var byTicket = {};
        var merged = [];
        function addList(list) {
            (list || []).forEach(function (t) {
                if (!t || typeof t !== 'object') return;
                var tk = String(t.ticket || '').trim();
                if (!tk) return;
                if (!byTicket[tk]) {
                    byTicket[tk] = true;
                    merged.push({
                        ticket: tk,
                        symbol: String(t.symbol || t.pair || 'MT5'),
                        side: String(t.side || 'BUY').toUpperCase(),
                        lot: Number(t.lot || 0.01),
                        entry: Number(t.entry || 0),
                        closePrice: Number(t.closePrice || 0),
                        pnl: Number(Number(t.pnl || 0).toFixed(2)),
                        timestamp: Number(t.timestamp || Date.parse(t.closedAt) || Date.now()),
                        closedAt: t.closedAt || new Date(Number(t.timestamp || Date.now())).toISOString(),
                        reason: String(t.reason || 'Closed')
                    });
                }
            });
        }
        // Prefer authoritative broker history first, then fill any local EA records
        addList(remoteList);
        addList(localList);
        merged.sort(function (a, b) { return b.timestamp - a.timestamp; });
        return merged;
    }

    function filterTradesByPeriod(trades, periodKey) {
        var now = Date.now();
        var cutoff = 0;
        if (periodKey === 'day') {
            var startOfDay = new Date();
            startOfDay.setHours(0, 0, 0, 0);
            cutoff = startOfDay.getTime();
        } else {
            var days = (PERIOD_META[periodKey] && PERIOD_META[periodKey].days) || 7;
            cutoff = now - days * 86400000;
        }
        return (trades || []).filter(function (t) {
            return Number(t.timestamp || 0) >= cutoff;
        });
    }

    function computeKpis(trades) {
        var wins = 0;
        var losses = 0;
        var grossProfit = 0;
        var grossLoss = 0;
        (trades || []).forEach(function (t) {
            var p = Number(t.pnl || 0);
            if (p >= 0) {
                wins++;
                grossProfit += p;
            } else {
                losses++;
                grossLoss += Math.abs(p);
            }
        });
        var total = wins + losses;
        var netProfit = grossProfit - grossLoss;
        var winRate = total > 0 ? (wins / total) * 100 : 0;
        var profitFactor = grossLoss > 0 ? (grossProfit / grossLoss) : (grossProfit > 0 ? 99.9 : 0);
        return {
            total: total,
            wins: wins,
            losses: losses,
            netProfit: Number(netProfit.toFixed(2)),
            grossProfit: Number(grossProfit.toFixed(2)),
            grossLoss: Number(grossLoss.toFixed(2)),
            winRate: Number(winRate.toFixed(1)),
            profitFactor: Number(profitFactor.toFixed(2))
        };
    }

    function fmtMoney(val, sym, showPlus) {
        var n = Number(val || 0);
        var sign = n < 0 ? '-' : (showPlus && n > 0 ? '+' : '');
        return sign + (sym || '$') + Math.abs(n).toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function buildWinLossDonutSvg(kpi) {
        var r = 36;
        var cx = 48;
        var cy = 48;
        var circ = 2 * Math.PI * r;
        var winFrac = kpi.total > 0 ? (kpi.wins / kpi.total) : 0;
        var winDash = (circ * winFrac).toFixed(2);
        var lossDash = (circ * (1 - winFrac)).toFixed(2);
        var winPctText = kpi.total > 0 ? (kpi.winRate.toFixed(0) + '%') : '0%';
        var winBarW = kpi.total > 0 ? Math.round((kpi.wins / kpi.total) * 100) : 0;
        var lossBarW = kpi.total > 0 ? (100 - winBarW) : 0;

        return [
            '<div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap;">',
            '  <svg width="96" height="96" viewBox="0 0 96 96" aria-label="Win Rate Donut Chart" style="flex-shrink:0;">',
            '    <circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="10"></circle>',
            kpi.total > 0
                ? '    <circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="#ff3b5c" stroke-width="10" stroke-dasharray="' + lossDash + ' ' + circ.toFixed(2) + '" stroke-dashoffset="-' + winDash + '" transform="rotate(-90 48 48)"></circle>'
                : '',
            kpi.total > 0
                ? '    <circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="#22c55e" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + winDash + ' ' + circ.toFixed(2) + '" transform="rotate(-90 48 48)"></circle>'
                : '',
            '    <text x="48" y="46" text-anchor="middle" fill="currentColor" font-size="15" font-weight="900">' + esc(winPctText) + '</text>',
            '    <text x="48" y="60" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-weight="700">WIN RATE</text>',
            '  </svg>',
            '  <div style="flex:1; min-width:140px; display:flex; flex-direction:column; gap:8px;">',
            '    <div>',
            '      <div style="display:flex; justify-content:space-between; font-size:11px; font-weight:700; margin-bottom:4px;">',
            '        <span style="color:#22c55e;">Wins: ' + kpi.wins + ' (' + winBarW + '%)</span>',
            '        <span style="color:#ff5470;">Losses: ' + kpi.losses + ' (' + lossBarW + '%)</span>',
            '      </div>',
            '      <div style="height:10px; border-radius:999px; overflow:hidden; background:rgba(148,163,184,0.16); display:flex;">',
            '        <div style="width:' + winBarW + '%; background:linear-gradient(90deg,#16a34a,#22c55e); transition:width 0.3s;"></div>',
            '        <div style="width:' + lossBarW + '%; background:linear-gradient(90deg,#dc2626,#ff3b5c); transition:width 0.3s;"></div>',
            '      </div>',
            '    </div>',
            '    <div style="font-size:10.5px; color:var(--text-400); line-height:1.4;">',
            kpi.total > 0
                ? ('Total ' + kpi.total + ' closed trade(s) in period • Profit Factor ' + kpi.profitFactor.toFixed(2))
                : 'No closed trades recorded in this period yet.',
            '    </div>',
            '  </div>',
            '</div>'
        ].join('');
    }

    function buildEquityCurveSvg(trades, sym) {
        var chronological = (trades || []).slice().sort(function (a, b) { return a.timestamp - b.timestamp; });
        var points = [{ label: 'Start', val: 0 }];
        var running = 0;
        chronological.forEach(function (t, i) {
            running += Number(t.pnl || 0);
            points.push({ label: '#' + (i + 1), val: Number(running.toFixed(2)) });
        });

        var w = 320;
        var h = 128;
        var padL = 8;
        var padR = 8;
        var padT = 14;
        var padB = 22;
        var plotW = w - padL - padR;
        var plotH = h - padT - padB;

        var minVal = Math.min.apply(null, points.map(function (p) { return p.val; }).concat([0]));
        var maxVal = Math.max.apply(null, points.map(function (p) { return p.val; }).concat([0]));
        if (maxVal === minVal) {
            maxVal += 10;
            minVal -= 10;
        }
        var span = maxVal - minVal;

        function mapX(i) {
            if (points.length <= 1) return padL + plotW / 2;
            return padL + (i / (points.length - 1)) * plotW;
        }
        function mapY(v) {
            return padT + ((maxVal - v) / span) * plotH;
        }

        var zeroY = mapY(0);
        var coords = points.map(function (p, i) {
            return mapX(i).toFixed(1) + ',' + mapY(p.val).toFixed(1);
        });
        var polyLine = coords.join(' ');
        var areaPath = 'M ' + mapX(0).toFixed(1) + ',' + zeroY.toFixed(1) + ' ' +
            points.map(function (p, i) { return 'L ' + mapX(i).toFixed(1) + ',' + mapY(p.val).toFixed(1); }).join(' ') +
            ' L ' + mapX(points.length - 1).toFixed(1) + ',' + zeroY.toFixed(1) + ' Z';

        var endVal = points[points.length - 1].val;
        var strokeColor = endVal >= 0 ? '#22c55e' : '#ff3b5c';
        var fillGradId = endVal >= 0 ? 'ptEqPosGrad' : 'ptEqNegGrad';
        var lastX = mapX(points.length - 1).toFixed(1);
        var lastY = mapY(endVal).toFixed(1);

        return [
            '<svg viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="128" preserveAspectRatio="none" aria-label="Cumulative Profit and Equity Curve" style="display:block; overflow:visible;">',
            '  <defs>',
            '    <linearGradient id="ptEqPosGrad" x1="0" y1="0" x2="0" y2="1">',
            '      <stop offset="0%" stop-color="#22c55e" stop-opacity="0.34"/>',
            '      <stop offset="100%" stop-color="#22c55e" stop-opacity="0.02"/>',
            '    </linearGradient>',
            '    <linearGradient id="ptEqNegGrad" x1="0" y1="0" x2="0" y2="1">',
            '      <stop offset="0%" stop-color="#ff3b5c" stop-opacity="0.34"/>',
            '      <stop offset="100%" stop-color="#ff3b5c" stop-opacity="0.02"/>',
            '    </linearGradient>',
            '  </defs>',
            '  <line x1="' + padL + '" y1="' + zeroY.toFixed(1) + '" x2="' + (w - padR) + '" y2="' + zeroY.toFixed(1) + '" stroke="rgba(148,163,184,0.35)" stroke-dasharray="4 3" stroke-width="1"/>',
            '  <path d="' + areaPath + '" fill="url(#' + fillGradId + ')"/>',
            '  <polyline fill="none" stroke="' + strokeColor + '" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" points="' + polyLine + '"/>',
            '  <circle cx="' + lastX + '" cy="' + lastY + '" r="4" fill="' + strokeColor + '" stroke="#050505" stroke-width="1.5"/>',
            '  <text x="' + padL + '" y="' + (h - 5) + '" fill="#94a3b8" font-size="9" font-weight="700">Start: ' + esc(fmtMoney(0, sym, false)) + '</text>',
            '  <text x="' + (w / 2).toFixed(0) + '" y="' + (h - 5) + '" text-anchor="middle" fill="#94a3b8" font-size="9" font-weight="700">Peak: ' + esc(fmtMoney(maxVal, sym, true)) + '</text>',
            '  <text x="' + (w - padR) + '" y="' + (h - 5) + '" text-anchor="end" fill="' + strokeColor + '" font-size="9.5" font-weight="800">Net: ' + esc(fmtMoney(endVal, sym, true)) + '</text>',
            '</svg>'
        ].join('');
    }

    function buildCsvContent(session, periodKey, kpi, trades) {
        var periodLabel = (PERIOD_META[periodKey] && PERIOD_META[periodKey].label) || periodKey;
        var lines = [];
        lines.push('PipTraderAI Per-Account Performance Report');
        lines.push('Account,' + '"' + session.label.replace(/"/g, '""') + '"');
        lines.push('Account ID,' + session.accountId);
        lines.push('Currency,' + session.currency);
        lines.push('Period,' + periodLabel);
        lines.push('Generated At,' + new Date().toISOString());
        lines.push('');
        lines.push('KPI,Value');
        lines.push('Net Profit,' + kpi.netProfit.toFixed(2) + ' ' + session.currency);
        lines.push('Win Rate,' + kpi.winRate.toFixed(1) + '%');
        lines.push('Total Trades,' + kpi.total);
        lines.push('Wins,' + kpi.wins);
        lines.push('Losses,' + kpi.losses);
        lines.push('Gross Profit,' + kpi.grossProfit.toFixed(2) + ' ' + session.currency);
        lines.push('Gross Loss,-' + kpi.grossLoss.toFixed(2) + ' ' + session.currency);
        lines.push('Profit Factor,' + kpi.profitFactor.toFixed(2));
        lines.push('');
        lines.push('Ticket,Closed At,Symbol,Side,Lot,Entry,Close Price,Realized PnL (' + session.currency + '),Reason');
        (trades || []).forEach(function (t) {
            lines.push([
                '"' + String(t.ticket).replace(/"/g, '""') + '"',
                '"' + String(t.closedAt).replace(/"/g, '""') + '"',
                '"' + String(t.symbol).replace(/"/g, '""') + '"',
                t.side,
                Number(t.lot || 0).toFixed(2),
                Number(t.entry || 0),
                Number(t.closePrice || 0),
                Number(t.pnl || 0).toFixed(2),
                '"' + String(t.reason || '').replace(/"/g, '""') + '"'
            ].join(','));
        });
        return lines.join('\n');
    }

    function buildShareSummaryText(session, periodKey, kpi) {
        var periodLabel = (PERIOD_META[periodKey] && PERIOD_META[periodKey].label) || periodKey;
        var sym = session.currencySymbol;
        return [
            'PipTraderAI Performance Report (' + periodLabel + ')',
            'Account: ' + session.label,
            'Net Profit: ' + fmtMoney(kpi.netProfit, sym, true) + ' ' + session.currency,
            'Win Rate: ' + kpi.winRate.toFixed(1) + '% (' + kpi.wins + 'W / ' + kpi.losses + 'L)',
            'Gross Profit: ' + fmtMoney(kpi.grossProfit, sym, true) + ' | Gross Loss: -' + fmtMoney(kpi.grossLoss, sym, false),
            'Profit Factor: ' + kpi.profitFactor.toFixed(2),
            'Powered by PipTraderAI'
        ].join('\n');
    }

    function downloadCsvReport() {
        var session = getActiveSessionInfo();
        if (!session) return;
        var filtered = filterTradesByPeriod(cachedTrades, activePeriod);
        var kpi = computeKpis(filtered);
        var csv = buildCsvContent(session, activePeriod, kpi, filtered);
        var filename = 'PipTraderAI_' + session.accountId.slice(0, 8) + '_' + activePeriod + '_report.csv';

        try {
            var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
            if (typeof window.showToast === 'function') window.showToast('CSV Report downloaded');
        } catch (_) {
            if (window.AndroidAiBridge && typeof window.AndroidAiBridge.shareText === 'function') {
                window.AndroidAiBridge.shareText(filename, csv);
                if (typeof window.showToast === 'function') window.showToast('Exporting CSV via Android Share');
            }
        }
    }

    function sharePerformanceReport() {
        var session = getActiveSessionInfo();
        if (!session) return;
        var filtered = filterTradesByPeriod(cachedTrades, activePeriod);
        var kpi = computeKpis(filtered);
        var title = 'PipTraderAI Performance Report';
        var text = buildShareSummaryText(session, activePeriod, kpi);

        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            navigator.share({ title: title, text: text }).catch(function () {
                fallbackShare(title, text);
            });
            return;
        }
        fallbackShare(title, text);
    }

    function fallbackShare(title, text) {
        if (window.AndroidAiBridge && typeof window.AndroidAiBridge.shareText === 'function') {
            window.AndroidAiBridge.shareText(title, text);
            return;
        }
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(text).then(function () {
                if (typeof window.showToast === 'function') window.showToast('Report copied to clipboard');
            }).catch(function () {
                if (typeof window.showToast === 'function') window.showToast('Unable to share report');
            });
            return;
        }
        if (typeof window.showToast === 'function') window.showToast('Report ready to share');
    }

    function render() {
        var root = document.getElementById('view-elite-report');
        if (!root) return;
        var session = getActiveSessionInfo();

        if (!session) {
            root.innerHTML = [
                '<div class="card" style="text-align:center; padding:26px 18px;">',
                '  <div style="width:54px; height:54px; border-radius:16px; background:var(--red-soft-bg); border:1px solid var(--red-soft-border); display:flex; align-items:center; justify-content:center; margin:0 auto 12px auto; color:var(--red-400); font-weight:900; font-size:20px;">%</div>',
                '  <h2 style="font-size:17px; font-weight:800; margin:0 0 6px 0;">Elite Performance &amp; Trade Reports</h2>',
                '  <p style="font-size:12.5px; color:var(--text-400); margin:0 0 16px 0; line-height:1.5;">Sign in with your Demo or Live MT5 account to unlock private Day, Week, Month, and Year analytics, graphs, and CSV exports.</p>',
                '  <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap; margin-bottom:10px;">',
                '    <button type="button" onclick="openMt5LoginModal()" class="luminous-cta" style="padding:12px 20px; min-height:48px;">Login MT5 Account</button>',
                '    <button type="button" onclick="loadDemoPresetAccount()" class="slate-btn" style="padding:12px 16px; min-height:48px;">Use Demo Account</button>',
                '  </div>',
                '  <button type="button" id="pt-elite-backtest-btn-guest" class="slate-btn" style="width:100%; min-height:46px; justify-content:center; border-color:var(--red-soft-border); font-size:12px; font-weight:800;">&#9201; Open Core Strategy Backtester</button>',
                '</div>'
            ].join('');
            var guestBtBtn = document.getElementById('pt-elite-backtest-btn-guest');
            if (guestBtBtn) {
                guestBtBtn.addEventListener('click', function () {
                    if (typeof window.openCoreStrategyBacktester === 'function') window.openCoreStrategyBacktester('XAUUSD');
                });
            }
            return;
        }

        var filtered = filterTradesByPeriod(cachedTrades, activePeriod);
        var kpi = computeKpis(filtered);
        var sym = session.currencySymbol;
        var netColor = kpi.netProfit >= 0 ? 'var(--buy-accent)' : 'var(--red-400)';

        var periodButtonsHtml = ['day', 'week', 'month', 'year'].map(function (key) {
            var active = key === activePeriod;
            var style = active
                ? 'flex:1; min-height:40px; border-radius:10px; border:1px solid var(--red-soft-border); background:var(--red-soft-bg); color:var(--red-400); font-size:11.5px; font-weight:800; cursor:pointer;'
                : 'flex:1; min-height:40px; border-radius:10px; border:1px solid var(--border-subtle); background:var(--bg-field); color:var(--text-400); font-size:11.5px; font-weight:700; cursor:pointer;';
            return '<button type="button" data-report-period="' + key + '" style="' + style + '">' + PERIOD_META[key].shortLabel + '</button>';
        }).join('');

        var recentRowsHtml = filtered.length
            ? filtered.slice(0, 20).map(function (t) {
                var win = t.pnl >= 0;
                var dtStr = '';
                try { dtStr = new Date(t.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) {}
                return [
                    '<div class="history-item ' + (win ? 'win' : '') + '">',
                    '  <div style="min-width:0;">',
                    '    <div class="row-center" style="gap:6px; flex-wrap:wrap;">',
                    '      <span style="font-weight:800; color:var(--text-primary);">' + esc(t.symbol) + '</span>',
                    '      <span style="font-size:9.5px; font-weight:800; padding:2px 6px; border-radius:6px; background:' + (t.side === 'BUY' ? 'var(--buy-soft-bg)' : 'var(--red-soft-bg)') + '; color:' + (t.side === 'BUY' ? 'var(--buy-accent)' : 'var(--red-400)') + ';">' + esc(t.side) + ' ' + Number(t.lot).toFixed(2) + '</span>',
                    '      <span class="history-reason-pill">' + esc(t.reason) + '</span>',
                    '    </div>',
                    '    <div class="field-mono" style="font-size:9.5px; color:var(--text-400); margin-top:2px;">#' + esc(t.ticket) + ' &bull; ' + esc(dtStr) + '</div>',
                    '  </div>',
                    '  <div class="field-mono" style="font-weight:800; font-size:12px; color:' + (win ? 'var(--buy-accent)' : 'var(--red-400)') + '; flex-shrink:0;">' + esc(fmtMoney(t.pnl, sym, true)) + '</div>',
                    '</div>'
                ].join('');
            }).join('')
            : '<div class="empty-box">No closed trades found for ' + esc(PERIOD_META[activePeriod].label) + '. Completed MT5 trades will appear here automatically.</div>';

        root.innerHTML = [
            '<div class="card">',
            '  <div class="row-between" style="margin-bottom:10px; gap:8px;">',
            '    <div style="min-width:0;">',
            '      <div style="font-size:13.5px; font-weight:900; letter-spacing:0.03em; text-transform:uppercase;">Elite Performance &amp; Reports</div>',
            '      <div class="field-mono" style="font-size:10px; color:var(--text-400); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' + esc(session.label) + ' &bull; ' + esc(session.currency) + '</div>',
            '    </div>',
            '    <button type="button" id="pt-report-refresh-btn" class="slate-btn" style="min-height:38px; padding:6px 11px; font-size:10.5px;">' + (isLoading ? 'Syncing...' : 'Refresh') + '</button>',
            '  </div>',

            '  <div class="row-between" style="gap:8px; margin-bottom:10px;">',
            '    <button type="button" id="pt-report-csv-btn" class="slate-btn" style="flex:1; min-height:46px; font-size:11.5px; font-weight:800; justify-content:center; border-color:var(--red-soft-border);">Download CSV Report</button>',
            '    <button type="button" id="pt-report-share-btn" class="luminous-cta" style="flex:1; min-height:46px; font-size:11.5px; font-weight:800;">Share Report</button>',
            '  </div>',
            '  <button type="button" id="pt-elite-backtest-btn" class="slate-btn" style="width:100%; min-height:46px; margin-bottom:12px; justify-content:center; border-color:var(--red-soft-border); background:linear-gradient(90deg,rgba(255,10,60,0.14),rgba(255,84,112,0.08)); font-size:12px; font-weight:900; color:var(--text-primary);"><span style="color:var(--red-400);">&#9201;</span><span>Core Strategy Backtester (Test Parallel Bursts on Broker Candles)</span></button>',

            '  <div style="display:flex; gap:6px; margin-bottom:12px;">' + periodButtonsHtml + '</div>',

            lastError
                ? ('<div style="font-size:10.5px; color:#fbbf24; background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.32); border-radius:10px; padding:7px 10px; margin-bottom:10px;">History sync note: ' + esc(lastError) + ' (showing local records)</div>')
                : '',

            '  <div class="grid-3" style="gap:8px; margin-bottom:12px;">',
            '    <div class="field-box"><div class="field-label">Net Profit</div><div class="field-mono" style="font-size:13px; font-weight:900; color:' + netColor + ';">' + esc(fmtMoney(kpi.netProfit, sym, true)) + '</div></div>',
            '    <div class="field-box"><div class="field-label">Win Rate</div><div class="field-mono" style="font-size:13px; font-weight:900; color:var(--text-primary);">' + kpi.winRate.toFixed(1) + '%</div></div>',
            '    <div class="field-box"><div class="field-label">Wins / Losses</div><div class="field-mono" style="font-size:13px; font-weight:900;"><span style="color:var(--buy-accent);">' + kpi.wins + 'W</span> / <span style="color:var(--red-400);">' + kpi.losses + 'L</span></div></div>',
            '    <div class="field-box"><div class="field-label">Gross Profit</div><div class="field-mono" style="font-size:12px; font-weight:800; color:var(--buy-accent);">' + esc(fmtMoney(kpi.grossProfit, sym, true)) + '</div></div>',
            '    <div class="field-box"><div class="field-label">Gross Loss</div><div class="field-mono" style="font-size:12px; font-weight:800; color:var(--red-400);">-' + esc(fmtMoney(kpi.grossLoss, sym, false)) + '</div></div>',
            '    <div class="field-box"><div class="field-label">Profit Factor</div><div class="field-mono" style="font-size:12px; font-weight:800; color:var(--text-primary);">' + kpi.profitFactor.toFixed(2) + '</div></div>',
            '  </div>',

            '  <div class="field-box" style="margin-bottom:10px; padding:12px;">',
            '    <div class="field-label" style="margin-bottom:8px;">Win Rate &amp; Loss Ratio Graph (' + esc(PERIOD_META[activePeriod].label) + ')</div>',
            buildWinLossDonutSvg(kpi),
            '  </div>',

            '  <div class="field-box" style="margin-bottom:12px; padding:12px;">',
            '    <div class="field-label" style="margin-bottom:6px;">Cumulative Profit &amp; Equity Growth Curve (' + esc(session.currency) + ')</div>',
            buildEquityCurveSvg(filtered, sym),
            '  </div>',

            '  <div class="section-header">',
            '    <span>Closed Trades (' + filtered.length + ')</span>',
            '    <span class="field-mono" style="color:var(--text-400);">' + esc(PERIOD_META[activePeriod].label) + '</span>',
            '  </div>',
            '  <div class="history-list">' + recentRowsHtml + '</div>',
            '</div>'
        ].join('');

        root.querySelectorAll('[data-report-period]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                activePeriod = btn.getAttribute('data-report-period') || 'week';
                render();
            });
        });
        var refBtn = document.getElementById('pt-report-refresh-btn');
        if (refBtn) refBtn.addEventListener('click', function () { refresh(true); });
        var csvBtn = document.getElementById('pt-report-csv-btn');
        if (csvBtn) csvBtn.addEventListener('click', downloadCsvReport);
        var shareBtn = document.getElementById('pt-report-share-btn');
        if (shareBtn) shareBtn.addEventListener('click', sharePerformanceReport);
        var eliteBtBtn = document.getElementById('pt-elite-backtest-btn');
        if (eliteBtBtn) {
            eliteBtBtn.addEventListener('click', function () {
                var st = window.PipTraderScalperSettings;
                var pair = (st && st.getEnabledSymbols ? st.getEnabledSymbols()[0] : 'XAUUSD') || 'XAUUSD';
                if (typeof window.openCoreStrategyBacktester === 'function') {
                    window.openCoreStrategyBacktester(pair);
                } else if (typeof window.openBacktestModal === 'function') {
                    window.openBacktestModal(pair);
                }
            });
        }
    }

    function refresh(forceRemote) {
        var session = getActiveSessionInfo();
        if (!session) {
            cachedAccountId = '';
            cachedTrades = [];
            lastError = '';
            render();
            return Promise.resolve([]);
        }

        var localList = readLocalAccountTrades(session.accountId);
        if (cachedAccountId !== session.accountId) {
            cachedAccountId = session.accountId;
            cachedTrades = mergeAndDedupeTrades([], localList);
        } else {
            cachedTrades = mergeAndDedupeTrades(cachedTrades, localList);
        }

        var adapter = window.PipTraderBrokerAdapter;
        if (!adapter || !adapter.isConnected() || typeof adapter.getTradeHistory !== 'function') {
            render();
            return Promise.resolve(cachedTrades);
        }

        isLoading = true;
        lastError = '';
        render();

        return adapter.getTradeHistory({ accountId: session.accountId })
            .then(function (remoteList) {
                cachedTrades = mergeAndDedupeTrades(remoteList, readLocalAccountTrades(session.accountId));
                lastError = '';
                return cachedTrades;
            })
            .catch(function (err) {
                lastError = (err && err.message) ? String(err.message) : 'Unable to reach /history';
                cachedTrades = mergeAndDedupeTrades([], readLocalAccountTrades(session.accountId));
                return cachedTrades;
            })
            .finally(function () {
                isLoading = false;
                render();
            });
    }

    window.addEventListener('piptrader:account-session-changed', function () {
        refresh(true);
    });
    window.addEventListener('piptrader:trade-closed', function () {
        refresh(false);
    });

    window.PipTraderPerformanceReport = {
        refresh: refresh,
        render: render,
        downloadCsvReport: downloadCsvReport,
        sharePerformanceReport: sharePerformanceReport
    };
})();
