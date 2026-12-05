/**
 * ============================================================================
 * PIPTRADER AI — BROKER-SYNCED BACKTEST ENGINE (backtestEngine.js)
 * ============================================================================
 * Runs the inbuilt M1/M5/HTF scalping engine bar-by-bar against REAL
 * historical OHLC candles fetched from the connected broker API
 * (TickerAll GET /v1/accounts/{accountId}/candles, Deriv, OANDA, MT5 Bridge).
 *
 * Dynamically populates symbols from GET /v1/accounts/{accountId}/symbols so
 * users can backtest ANY metal (Gold/Silver), commodity, 24/7 crypto (BTCUSD),
 * index, or Forex pair offered by their specific MT5 broker before going live.
 * ============================================================================
 */
(function initBacktestEngine() {
    'use strict';

    var adapter = window.PipTraderBrokerAdapter;
    if (!adapter) return;

    // =========================================================================
    // 1. INJECT NON-INTRUSIVE BACKTEST BUTTON INTO AUTO-SCALPING CONTROLS
    // =========================================================================
    var closeAllBtn = document.querySelector('.close-all-btn');
    if (closeAllBtn && closeAllBtn.parentNode && closeAllBtn.parentNode.parentNode) {
        var triggerWrap = closeAllBtn.parentNode;
        var launchBtn = document.createElement('button');
        launchBtn.id = 'pt-backtest-launch-btn';
        launchBtn.type = 'button';
        launchBtn.className = 'slate-btn';
        launchBtn.setAttribute('aria-label', 'Open Broker-Synced Historical Backtest Engine');
        launchBtn.style.cssText = [
            'width:100%', 'margin-bottom:12px', 'padding:10px 12px',
            'border-color:var(--red-soft-border)', 'justify-content:center',
            'font-size:12px', 'font-weight:700'
        ].join(';');
        launchBtn.innerHTML =
            '<span style="color:var(--red-400);font-weight:800;">&#9201;</span>' +
            '<span>Backtest Strategy on Broker Historical Candles</span>';
        launchBtn.addEventListener('click', openBacktestModal);
        triggerWrap.parentNode.insertBefore(launchBtn, triggerWrap.nextSibling);
    }

    // =========================================================================
    // 2. SHADOW DOM MODAL UI (MATCHES DARK + LUMINOUS RED AESTHETIC)
    // =========================================================================
    var host = document.createElement('div');
    host.id = 'pt-backtest-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:9985;display:none;';
    var shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = [
        '<style>',
        '  *, *::before, *::after { box-sizing: border-box; }',
        '  .ov { position:fixed; inset:0; background:rgba(5,8,15,0.84); backdrop-filter:blur(8px); display:flex; align-items:center; justify-content:center; padding:12px; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; color:#f8fafc; }',
        '  .sheet { width:100%; max-width:460px; max-height:90vh; overflow-y:auto; background:#131826; border:1px solid rgba(255,59,92,0.42); border-radius:24px; padding:18px; box-shadow:0 24px 60px rgba(0,0,0,0.68), 0 0 28px rgba(255,23,68,0.18); }',
        '  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; }',
        '  .title { font-size:16px; font-weight:800; margin:0; color:#fff; }',
        '  .sub { font-size:11.5px; color:#94a3b8; margin:4px 0 12px; line-height:1.45; }',
        '  .close-btn { width:34px; height:34px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#cbd5e1; font-weight:800; cursor:pointer; }',
        '  .grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:8px; }',
        '  .grid-3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; }',
        '  .field { background:#0d111b; border:1px solid #1e293b; border-radius:12px; padding:8px 10px; margin-bottom:9px; }',
        '  .lbl { display:block; font-size:9.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#94a3b8; margin-bottom:4px; }',
        '  .inp, .sel { width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:12px; font-weight:600; font-family:inherit; }',
        '  .sel option, .sel optgroup { background:#131826; color:#fff; }',
        '  .cta { width:100%; padding:12px; border-radius:13px; border:none; cursor:pointer; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); box-shadow:0 4px 20px rgba(255,23,68,0.46); color:#fff; font-size:13px; font-weight:800; min-height:46px; }',
        '  .cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .btn-slate { width:100%; padding:10px; border-radius:11px; border:1px solid #334155; background:#1e293b; color:#e2e8f0; font-size:12px; font-weight:700; cursor:pointer; }',
        '  .msg { font-size:11.5px; padding:9px 11px; border-radius:11px; margin-bottom:10px; display:none; line-height:1.45; }',
        '  .msg.err { display:block; background:rgba(255,23,68,0.15); border:1px solid rgba(255,59,92,0.45); color:#ff7a92; }',
        '  .msg.ok { display:block; background:rgba(34,211,238,0.14); border:1px solid rgba(34,211,238,0.38); color:#22d3ee; }',
        '  .msg.warn { display:block; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.38); color:#fbbf24; }',
        '  .kpi-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin:12px 0; }',
        '  .kpi { background:#0d111b; border:1px solid #1e293b; border-radius:14px; padding:10px 12px; }',
        '  .kpi-lbl { font-size:9.5px; text-transform:uppercase; color:#94a3b8; font-weight:700; letter-spacing:0.04em; }',
        '  .kpi-val { font-size:16px; font-weight:800; margin-top:3px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }',
        '  .pos { color:#22d3ee; }',
        '  .neg { color:#ff5470; }',
        '  .chart-wrap { background:#0d111b; border:1px solid #1e293b; border-radius:14px; padding:10px; margin-bottom:12px; }',
        '  .chart-hdr { font-size:10px; color:#94a3b8; font-weight:700; text-transform:uppercase; margin-bottom:6px; display:flex; justify-content:space-between; }',
        '  canvas { width:100%; height:112px; display:block; }',
        '  .trades-hdr { font-size:10.5px; font-weight:700; text-transform:uppercase; color:#94a3b8; margin:0 0 6px; display:flex; justify-content:space-between; }',
        '  .trades-box { background:#0d111b; border:1px solid #1e293b; border-radius:14px; max-height:220px; overflow-y:auto; padding:6px; }',
        '  .t-row { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:7px 8px; border-bottom:1px solid rgba(30,41,59,0.75); font-size:11px; }',
        '  .t-row:last-child { border-bottom:none; }',
        '  .t-meta { color:#94a3b8; font-size:10px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; margin-top:2px; }',
        '  .t-pill { font-size:9.5px; font-weight:800; padding:2px 6px; border-radius:6px; }',
        '  .t-buy { background:rgba(34,211,238,0.16); color:#22d3ee; }',
        '  .t-sell { background:rgba(255,23,68,0.18); color:#ff6b81; }',
        '  .t-pnl { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-weight:800; font-size:11.5px; text-align:right; }',
        '  .hidden { display:none !important; }',
        '</style>',
        '<div class="ov" id="bt-backdrop">',
        '  <div class="sheet">',
        '    <div class="row" style="margin-bottom:4px;">',
        '      <h3 class="title">Broker-Synced Backtest</h3>',
        '      <button type="button" class="close-btn" id="bt-close" aria-label="Close">✕</button>',
        '    </div>',
        '    <p class="sub">Test the inbuilt scalping engine bar-by-bar on real historical OHLC candles fetched directly from your connected MT5 broker.</p>',
        '    <div id="bt-msg" class="msg"></div>',

        '    <div id="bt-disconnected-box" class="hidden" style="margin-bottom:12px;">',
        '      <button type="button" id="bt-open-api-btn" class="btn-slate">Open API &amp; Bridge Settings to Connect Broker</button>',
        '    </div>',

        '    <div id="bt-form">',
        '      <div class="field">',
        '        <label class="lbl" for="bt-filter">Filter Broker Symbols (Gold, Silver, BTCUSD, Forex...)</label>',
        '        <input id="bt-filter" class="inp" type="text" placeholder="Type to filter broker symbols (e.g. XAU, BTC, EUR)">',
        '      </div>',
        '      <div class="field">',
        '        <label class="lbl" for="bt-symbol">Broker Symbol (<span id="bt-sym-count">0</span> synced)</label>',
        '        <select id="bt-symbol" class="sel"></select>',
        '      </div>',
        '      <div class="grid-3">',
        '        <div class="field">',
        '          <label class="lbl" for="bt-tf">Timeframe</label>',
        '          <select id="bt-tf" class="sel">',
        '            <option value="M1">M1</option>',
        '            <option value="M5" selected>M5</option>',
        '            <option value="M15">M15</option>',
        '            <option value="H1">H1</option>',
        '            <option value="H4">H4</option>',
        '            <option value="D1">D1</option>',
        '          </select>',
        '        </div>',
        '        <div class="field">',
        '          <label class="lbl" for="bt-hours">Lookback</label>',
        '          <select id="bt-hours" class="sel">',
        '            <option value="12">12 Hours</option>',
        '            <option value="24">24 Hours</option>',
        '            <option value="48" selected>48 Hours</option>',
        '            <option value="72">72 Hours</option>',
        '            <option value="168">7 Days</option>',
        '            <option value="336">14 Days</option>',
        '            <option value="720">30 Days</option>',
        '            <option value="custom">Custom ISO</option>',
        '          </select>',
        '        </div>',
        '        <div class="field">',
        '          <label class="lbl" for="bt-lot">Lot Size</label>',
        '          <input id="bt-lot" class="inp" type="number" step="0.01" min="0.01" value="0.10">',
        '        </div>',
        '      </div>',
        '      <div id="bt-custom-dates" class="grid-2 hidden">',
        '        <div class="field"><label class="lbl" for="bt-from">From (ISO Date)</label><input id="bt-from" class="inp" type="datetime-local"></div>',
        '        <div class="field"><label class="lbl" for="bt-to">To (ISO Date)</label><input id="bt-to" class="inp" type="datetime-local"></div>',
        '      </div>',
        '      <div class="grid-3">',
        '        <div class="field"><label class="lbl" for="bt-cap">Start Capital ($)</label><input id="bt-cap" class="inp" type="number" min="100" step="100" value="10000"></div>',
        '        <div class="field"><label class="lbl" for="bt-sl">SL (Pips)</label><input id="bt-sl" class="inp" type="number" min="1" step="1" value="6"></div>',
        '        <div class="field"><label class="lbl" for="bt-tp">TP (Pips)</label><input id="bt-tp" class="inp" type="number" min="1" step="1" value="12"></div>',
        '      </div>',
        '      <button type="button" id="bt-run-btn" class="cta">Run Backtest on Real Broker Candles</button>',
        '    </div>',

        '    <div id="bt-results" class="hidden">',
        '      <div class="kpi-grid">',
        '        <div class="kpi"><div class="kpi-lbl">Total Trades</div><div class="kpi-val" id="res-trades">0</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Win Rate</div><div class="kpi-val" id="res-winrate">0%</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Net Profit / Loss</div><div class="kpi-val" id="res-net">$0.00</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Max Drawdown</div><div class="kpi-val neg" id="res-dd">0.00%</div></div>',
        '      </div>',
        '      <div class="chart-wrap">',
        '        <div class="chart-hdr"><span>Equity Curve</span><span id="res-bars-meta">0 candles</span></div>',
        '        <canvas id="bt-canvas" width="400" height="112"></canvas>',
        '      </div>',
        '      <div class="trades-hdr"><span>Historical Entries &amp; Exits</span><span id="res-pf">PF: --</span></div>',
        '      <div id="bt-trades-list" class="trades-box"></div>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('\n');

    document.body.appendChild(host);

    // =========================================================================
    // 3. SYMBOL POPULATION & MODAL STATE
    // =========================================================================
    var cachedBrokerSymbols = [];

    function showMsg(text, kind) {
        var el = shadow.getElementById('bt-msg');
        if (!text) {
            el.className = 'msg';
            el.textContent = '';
            return;
        }
        el.className = 'msg ' + (kind || 'err');
        el.textContent = text;
    }

    function renderSymbolDropdown(filterText) {
        var sel = shadow.getElementById('bt-symbol');
        var q = String(filterText || '').trim().toUpperCase();
        var filtered = cachedBrokerSymbols.filter(function (s) {
            if (!q) return true;
            return (String(s.code || '').toUpperCase().indexOf(q) !== -1) ||
                (String(s.displayName || '').toUpperCase().indexOf(q) !== -1) ||
                (String(s.category || '').toUpperCase().indexOf(q) !== -1);
        });

        sel.innerHTML = '';
        shadow.getElementById('bt-sym-count').textContent = String(filtered.length);

        if (!filtered.length) {
            var emptyOpt = document.createElement('option');
            emptyOpt.value = '';
            emptyOpt.textContent = cachedBrokerSymbols.length
                ? 'No matching broker symbols'
                : 'Connect broker API to load symbols';
            sel.appendChild(emptyOpt);
            return;
        }

        var groups = { Metals: [], Crypto: [], Forex: [], Indices: [] };
        filtered.forEach(function (s) {
            var cat = groups[s.category] ? s.category : 'Forex';
            groups[cat].push(s);
        });

        ['Metals', 'Crypto', 'Forex', 'Indices'].forEach(function (cat) {
            if (!groups[cat].length) return;
            var og = document.createElement('optgroup');
            og.label = cat + ' (' + groups[cat].length + ')';
            groups[cat].forEach(function (s) {
                var opt = document.createElement('option');
                opt.value = s.code;
                opt.textContent = s.code + (s.displayName && s.displayName !== s.code ? ' — ' + s.displayName : '');
                og.appendChild(opt);
            });
            sel.appendChild(og);
        });

        // Pre-select whatever symbol is currently chosen on the main EA dropdown if present
        var mainPair = document.getElementById('ea-pair');
        if (mainPair && mainPair.value) {
            for (var i = 0; i < filtered.length; i++) {
                if (filtered[i].code === mainPair.value) {
                    sel.value = mainPair.value;
                    break;
                }
            }
        }
    }

    function syncBacktestControlsFromBroker() {
        var connected = adapter.isConnected();
        shadow.getElementById('bt-disconnected-box').classList.toggle('hidden', connected);
        shadow.getElementById('bt-run-btn').disabled = !connected;

        var eaLot = document.getElementById('ea-lot');
        if (eaLot && parseFloat(eaLot.value) > 0) {
            shadow.getElementById('bt-lot').value = eaLot.value;
        }

        if (!connected) {
            cachedBrokerSymbols = [];
            renderSymbolDropdown('');
            showMsg('Connect your TickerAll MT5 (or broker) API first so Backtest can load your broker\'s exact symbols and real historical candles.', 'warn');
            return;
        }

        var info = adapter.getConnectionInfo();
        if (info && info.balance > 0) {
            shadow.getElementById('bt-cap').value = String(Math.round(info.balance));
        }

        cachedBrokerSymbols = adapter.getCachedSymbols();
        if (cachedBrokerSymbols.length) {
            renderSymbolDropdown(shadow.getElementById('bt-filter').value);
            showMsg('Synced ' + cachedBrokerSymbols.length + ' instruments from ' + info.provider + ' (' + info.server + ').', 'ok');
        } else {
            showMsg('Fetching live symbol list from ' + info.provider + '...', 'ok');
            adapter.getAvailableSymbols()
                .then(function (list) {
                    cachedBrokerSymbols = list || [];
                    renderSymbolDropdown(shadow.getElementById('bt-filter').value);
                    showMsg('Loaded ' + cachedBrokerSymbols.length + ' broker symbols.', 'ok');
                })
                .catch(function (err) {
                    showMsg('Could not load broker symbols: ' + err.message, 'err');
                });
        }
    }

    window.addEventListener('piptrader:broker-symbols-updated', function (ev) {
        if (ev && ev.detail && Array.isArray(ev.detail.symbols)) {
            cachedBrokerSymbols = ev.detail.symbols;
            renderSymbolDropdown(shadow.getElementById('bt-filter').value);
        }
    });

    window.addEventListener('piptrader:broker-disconnected', function () {
        cachedBrokerSymbols = [];
        renderSymbolDropdown('');
    });

    // =========================================================================
    // 4. BAR-BY-BAR SCALPING ENGINE BACKTEST MATH (NO LOOK-AHEAD BIAS)
    // =========================================================================
    function computeEma(values, period) {
        var k = 2 / (period + 1);
        var out = new Array(values.length);
        var prev = values[0];
        out[0] = prev;
        for (var i = 1; i < values.length; i++) {
            prev = values[i] * k + prev * (1 - k);
            out[i] = prev;
        }
        return out;
    }

    function computeRsi(values, period) {
        var out = new Array(values.length).fill(50);
        if (values.length <= period) return out;
        var gains = 0;
        var losses = 0;
        for (var i = 1; i <= period; i++) {
            var diff = values[i] - values[i - 1];
            if (diff >= 0) gains += diff;
            else losses -= diff;
        }
        var avgGain = gains / period;
        var avgLoss = losses / period;
        out[period] = avgLoss === 0 ? 100 : (100 - (100 / (1 + avgGain / avgLoss)));
        for (var j = period + 1; j < values.length; j++) {
            var d = values[j] - values[j - 1];
            var g = d > 0 ? d : 0;
            var l = d < 0 ? -d : 0;
            avgGain = ((avgGain * (period - 1)) + g) / period;
            avgLoss = ((avgLoss * (period - 1)) + l) / period;
            out[j] = avgLoss === 0 ? 100 : (100 - (100 / (1 + avgGain / avgLoss)));
        }
        return out;
    }

    function pipDollarValuePerLot(symInfo) {
        var code = String((symInfo && symInfo.code) || '').toUpperCase();
        var cat = symInfo && symInfo.category;
        if (cat === 'Metals' || code.indexOf('XAU') !== -1 || code.indexOf('GOLD') !== -1) return 10; // $10 per 0.10 move on 1.00 lot (100 oz)
        if (cat === 'Crypto' || code.indexOf('BTC') !== -1 || code.indexOf('ETH') !== -1) return 1; // $1 per $1 move per 1.0 lot
        if (cat === 'Indices') return 1;
        return 10; // Standard Forex lot ($10/pip)
    }

    function runScalpingBacktest(candles, symInfo, cfg) {
        var closes = candles.map(function (c) { return c.close; });
        var emaFast = computeEma(closes, 8);
        var emaSlow = computeEma(closes, 21);
        var rsi14 = computeRsi(closes, 14);

        var pipSize = (symInfo && symInfo.pipSize) || 0.01;
        var decimals = (symInfo && symInfo.decimals) || 2;
        var spreadPrice = (symInfo && symInfo.spread && symInfo.spread > 0) ? symInfo.spread : (pipSize * 1.2);
        var slDist = cfg.slPips * pipSize;
        var tpDist = cfg.tpPips * pipSize;
        var dollarPerPip = pipDollarValuePerLot(symInfo) * cfg.lotSize;

        var balance = cfg.startCapital;
        var peakEquity = balance;
        var maxDrawdownPct = 0;
        var equityCurve = [balance];
        var openTrades = [];
        var closedTrades = [];
        var maxConcurrent = 3; // Matches inbuilt scalping engine openPositions.length < 3

        function closeTradeAt(trade, exitPrice, exitTime, reason) {
            var priceDiff = trade.side === 'BUY' ? (exitPrice - trade.entryPrice) : (trade.entryPrice - exitPrice);
            var pips = priceDiff / pipSize;
            var pnl = Number((pips * dollarPerPip).toFixed(2));
            balance = Number((balance + pnl).toFixed(2));
            if (balance > peakEquity) peakEquity = balance;
            var dd = peakEquity > 0 ? ((peakEquity - balance) / peakEquity) * 100 : 0;
            if (dd > maxDrawdownPct) maxDrawdownPct = dd;
            equityCurve.push(balance);

            closedTrades.push({
                side: trade.side,
                lotSize: cfg.lotSize,
                entryTime: trade.entryTime,
                entryPrice: Number(trade.entryPrice.toFixed(decimals)),
                exitTime: exitTime,
                exitPrice: Number(exitPrice.toFixed(decimals)),
                reason: reason,
                pips: Number(pips.toFixed(1)),
                pnl: pnl
            });
        }

        for (var i = 22; i < candles.length; i++) {
            var bar = candles[i];
            var prev = candles[i - 1];

            // 1. Check SL / TP exits on existing positions using real bar High/Low (worst-case SL first)
            for (var p = openTrades.length - 1; p >= 0; p--) {
                var tr = openTrades[p];
                if (tr.side === 'BUY') {
                    if (bar.low <= tr.slPrice) {
                        closeTradeAt(tr, tr.slPrice, bar.time, 'SL Hit');
                        openTrades.splice(p, 1);
                    } else if (bar.high >= tr.tpPrice) {
                        closeTradeAt(tr, tr.tpPrice, bar.time, 'TP Hit');
                        openTrades.splice(p, 1);
                    }
                } else {
                    if (bar.high >= tr.slPrice) {
                        closeTradeAt(tr, tr.slPrice, bar.time, 'SL Hit');
                        openTrades.splice(p, 1);
                    } else if (bar.low <= tr.tpPrice) {
                        closeTradeAt(tr, tr.tpPrice, bar.time, 'TP Hit');
                        openTrades.splice(p, 1);
                    }
                }
            }

            // 2. Evaluate inbuilt M1/M5 momentum & order-flow scalp signal on completed prior bar
            if (openTrades.length < maxConcurrent && i < candles.length - 1) {
                var bullTrend = emaFast[i - 1] > emaSlow[i - 1];
                var bearTrend = emaFast[i - 1] < emaSlow[i - 1];
                var bullImpulse = prev.close > prev.open && rsi14[i - 1] >= 52 && rsi14[i - 1] <= 74;
                var bearImpulse = prev.close < prev.open && rsi14[i - 1] <= 48 && rsi14[i - 1] >= 26;
                var prev2 = candles[i - 2];
                var bullBreak = prev.close > prev2.high;
                var bearBreak = prev.close < prev2.low;

                var signalSide = null;
                if (bullTrend && bullImpulse && bullBreak) signalSide = 'BUY';
                else if (bearTrend && bearImpulse && bearBreak) signalSide = 'SELL';

                if (signalSide) {
                    var fillEntry = signalSide === 'BUY' ? (bar.open + spreadPrice * 0.5) : (bar.open - spreadPrice * 0.5);
                    openTrades.push({
                        side: signalSide,
                        entryTime: bar.time,
                        entryPrice: fillEntry,
                        slPrice: signalSide === 'BUY' ? (fillEntry - slDist) : (fillEntry + slDist),
                        tpPrice: signalSide === 'BUY' ? (fillEntry + tpDist) : (fillEntry - tpDist)
                    });
                }
            }
        }

        // Close any still-open positions at the final candle close
        var lastBar = candles[candles.length - 1];
        for (var k = 0; k < openTrades.length; k++) {
            closeTradeAt(openTrades[k], lastBar.close, lastBar.time, 'End of Test');
        }

        var wins = 0;
        var grossProfit = 0;
        var grossLoss = 0;
        closedTrades.forEach(function (t) {
            if (t.pnl >= 0) {
                wins++;
                grossProfit += t.pnl;
            } else {
                grossLoss += Math.abs(t.pnl);
            }
        });

        var netPnl = Number((balance - cfg.startCapital).toFixed(2));
        var netPct = cfg.startCapital > 0 ? Number(((netPnl / cfg.startCapital) * 100).toFixed(2)) : 0;
        var winRate = closedTrades.length > 0 ? Number(((wins / closedTrades.length) * 100).toFixed(1)) : 0;
        var profitFactor = grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 99 : 0);

        return {
            totalTrades: closedTrades.length,
            wins: wins,
            winRate: winRate,
            netPnl: netPnl,
            netPct: netPct,
            maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
            profitFactor: profitFactor,
            finalEquity: balance,
            equityCurve: equityCurve,
            trades: closedTrades,
            decimals: decimals
        };
    }

    // =========================================================================
    // 5. EQUITY CURVE RENDERER & RESULTS DISPLAY (XSS-SAFE DOM CONSTRUCTION)
    // =========================================================================
    function drawEquityCurve(points, startCapital) {
        var canvas = shadow.getElementById('bt-canvas');
        if (!canvas || !canvas.getContext) return;
        var ctx = canvas.getContext('2d');
        var w = canvas.width;
        var h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        if (!points || points.length < 2) {
            ctx.fillStyle = '#64748b';
            ctx.font = '11px monospace';
            ctx.fillText('Not enough trades for equity curve.', 12, h / 2);
            return;
        }

        var minVal = Math.min.apply(null, points);
        var maxVal = Math.max.apply(null, points);
        if (maxVal === minVal) {
            maxVal += 10;
            minVal -= 10;
        }
        var pad = 10;
        var spanX = w - pad * 2;
        var spanY = h - pad * 2;

        // Baseline (start capital)
        var baseY = h - pad - ((startCapital - minVal) / (maxVal - minVal)) * spanY;
        ctx.strokeStyle = 'rgba(148,163,184,0.28)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(pad, baseY);
        ctx.lineTo(w - pad, baseY);
        ctx.stroke();
        ctx.setLineDash([]);

        var isPositive = points[points.length - 1] >= startCapital;
        ctx.strokeStyle = isPositive ? '#22d3ee' : '#ff2e55';
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (var i = 0; i < points.length; i++) {
            var x = pad + (i / (points.length - 1)) * spanX;
            var y = h - pad - ((points[i] - minVal) / (maxVal - minVal)) * spanY;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
    }

    function fmtTs(ms) {
        try {
            var d = new Date(ms);
            return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
                d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch (_) {
            return '';
        }
    }

    function renderResults(result, symbolCode, candleCount, startCapital) {
        shadow.getElementById('bt-results').classList.remove('hidden');
        shadow.getElementById('res-trades').textContent = String(result.totalTrades);
        shadow.getElementById('res-winrate').textContent = result.winRate.toFixed(1) + '%';

        var netEl = shadow.getElementById('res-net');
        netEl.textContent = (result.netPnl >= 0 ? '+' : '-') + '$' + Math.abs(result.netPnl).toFixed(2) +
            ' (' + (result.netPct >= 0 ? '+' : '') + result.netPct + '%)';
        netEl.className = 'kpi-val ' + (result.netPnl >= 0 ? 'pos' : 'neg');

        shadow.getElementById('res-dd').textContent = '-' + result.maxDrawdownPct.toFixed(2) + '%';
        shadow.getElementById('res-bars-meta').textContent = symbolCode + ' • ' + candleCount + ' candles';
        shadow.getElementById('res-pf').textContent = 'PF: ' + result.profitFactor;

        drawEquityCurve(result.equityCurve, startCapital);

        var listEl = shadow.getElementById('bt-trades-list');
        listEl.innerHTML = '';

        if (!result.trades.length) {
            var empty = document.createElement('div');
            empty.style.cssText = 'padding:16px;text-align:center;color:#94a3b8;font-size:11.5px;';
            empty.textContent = 'No qualifying scalping entries triggered during this historical window. Try increasing Lookback Hours or switching timeframe.';
            listEl.appendChild(empty);
            return;
        }

        // Show newest simulated trades first (up to 120 rows for crisp performance)
        var slice = result.trades.slice().reverse().slice(0, 120);
        slice.forEach(function (t) {
            var row = document.createElement('div');
            row.className = 't-row';

            var left = document.createElement('div');
            var topLine = document.createElement('div');
            topLine.style.cssText = 'display:flex;align-items:center;gap:6px;';

            var sidePill = document.createElement('span');
            sidePill.className = 't-pill ' + (t.side === 'BUY' ? 't-buy' : 't-sell');
            sidePill.textContent = t.side + ' ' + t.lotSize;

            var reasonSpan = document.createElement('span');
            reasonSpan.style.cssText = 'font-weight:700;color:#e2e8f0;';
            reasonSpan.textContent = t.reason;

            topLine.appendChild(sidePill);
            topLine.appendChild(reasonSpan);

            var pricesMeta = document.createElement('div');
            pricesMeta.className = 't-meta';
            pricesMeta.textContent =
                'In ' + t.entryPrice.toFixed(result.decimals) + ' (' + fmtTs(t.entryTime) + ')' +
                ' -> Out ' + t.exitPrice.toFixed(result.decimals) + ' (' + fmtTs(t.exitTime) + ')';

            left.appendChild(topLine);
            left.appendChild(pricesMeta);

            var right = document.createElement('div');
            right.className = 't-pnl ' + (t.pnl >= 0 ? 'pos' : 'neg');
            right.textContent = (t.pnl >= 0 ? '+' : '-') + '$' + Math.abs(t.pnl).toFixed(2);

            row.appendChild(left);
            row.appendChild(right);
            listEl.appendChild(row);
        });
    }

    // =========================================================================
    // 6. EVENT WIRING & ANDROID BACK HANDLER
    // =========================================================================
    function openBacktestModal() {
        showMsg('', '');
        syncBacktestControlsFromBroker();
        host.style.display = 'block';
    }

    function closeBacktestModal() {
        host.style.display = 'none';
    }

    window.openBacktestModal = openBacktestModal;

    var prevBackHandler = window.handleAndroidBack;
    window.handleAndroidBack = function () {
        if (host.style.display === 'block') {
            closeBacktestModal();
            return 'handled';
        }
        return typeof prevBackHandler === 'function' ? prevBackHandler() : 'exit';
    };

    shadow.getElementById('bt-close').addEventListener('click', closeBacktestModal);
    shadow.getElementById('bt-backdrop').addEventListener('click', function (e) {
        if (e.target === shadow.getElementById('bt-backdrop')) closeBacktestModal();
    });

    shadow.getElementById('bt-open-api-btn').addEventListener('click', function () {
        closeBacktestModal();
        if (typeof window.openApiBridgeSettings === 'function') {
            window.openApiBridgeSettings();
        }
    });

    shadow.getElementById('bt-filter').addEventListener('input', function (e) {
        renderSymbolDropdown(e.target.value);
    });

    shadow.getElementById('bt-hours').addEventListener('change', function (e) {
        shadow.getElementById('bt-custom-dates').classList.toggle('hidden', e.target.value !== 'custom');
    });

    shadow.getElementById('bt-run-btn').addEventListener('click', function () {
        if (!adapter.isConnected()) {
            showMsg('Connect your broker API first to run a broker-synced backtest.', 'err');
            return;
        }
        var symbol = shadow.getElementById('bt-symbol').value;
        if (!symbol) {
            showMsg('Select a broker symbol first.', 'err');
            return;
        }
        var timeframe = shadow.getElementById('bt-tf').value || 'M5';
        var hoursVal = shadow.getElementById('bt-hours').value;
        var lotSize = Math.max(0.01, parseFloat(shadow.getElementById('bt-lot').value) || 0.10);
        var startCap = Math.max(100, parseFloat(shadow.getElementById('bt-cap').value) || 10000);
        var slPips = Math.max(1, parseFloat(shadow.getElementById('bt-sl').value) || 6);
        var tpPips = Math.max(1, parseFloat(shadow.getElementById('bt-tp').value) || 12);

        var reqParams = { symbol: symbol, timeframe: timeframe };
        if (hoursVal === 'custom') {
            var fromVal = shadow.getElementById('bt-from').value;
            var toVal = shadow.getElementById('bt-to').value;
            if (!fromVal || !toVal) {
                showMsg('Enter both From and To ISO dates for a custom range.', 'err');
                return;
            }
            reqParams.from = new Date(fromVal).toISOString();
            reqParams.to = new Date(toVal).toISOString();
        } else {
            reqParams.hours = Number(hoursVal) || 48;
        }

        var btn = shadow.getElementById('bt-run-btn');
        btn.disabled = true;
        btn.textContent = 'Fetching Broker Historical Candles...';
        showMsg('Requesting ' + symbol + ' (' + timeframe + ') candles from connected broker...', 'ok');

        adapter.getHistoricalCandles(reqParams)
            .then(function (candles) {
                if (!candles || candles.length < 25) {
                    throw new Error('Broker returned only ' + (candles ? candles.length : 0) + ' candles (need at least 25 bars). Try a longer lookback window.');
                }
                var symInfo = adapter.resolveSymbol(symbol) || { code: symbol, pipSize: 0.01, decimals: 2, spread: 0 };
                var result = runScalpingBacktest(candles, symInfo, {
                    lotSize: lotSize,
                    startCapital: startCap,
                    slPips: slPips,
                    tpPips: tpPips
                });
                renderResults(result, symInfo.code, candles.length, startCap);
                showMsg(
                    'Backtest complete on ' + candles.length + ' real ' + timeframe + ' candles (' + symInfo.code + ').',
                    'ok'
                );
            })
            .catch(function (err) {
                showMsg('Backtest failed: ' + (err.message || 'Could not load candles.'), 'err');
            })
            .finally(function () {
                btn.disabled = false;
                btn.textContent = 'Run Backtest on Real Broker Candles';
            });
    });
})();
