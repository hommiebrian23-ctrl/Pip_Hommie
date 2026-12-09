/**
 * ============================================================================
 * PIPTRADER AI — CORE STRATEGY BACKTESTER (backtestEngine.js)
 * ============================================================================
 * Runs the EXACT SAME `window.PipScalperCore.runHistoricalBacktest(...)`
 * engine used by the live sub-second parallel burst scalper against REAL
 * historical OHLC candles fetched from the TickerAll Cloud MT5 proxy:
 *   GET /v1/accounts/{accountId}/candles?symbol={resolved}&timeframe={tf}&hours={h}
 * Accessible from both the Quotes view and the Elite tab.
 * ============================================================================
 */
(function initCoreStrategyBacktester() {
    'use strict';

    var adapter = window.PipTraderBrokerAdapter;
    if (!adapter) return;

    var CORE_PAIRS = ['XAUUSD', 'BTCUSD', 'EURUSD', 'GBPJPY'];
    var cachedBrokerSymbols = [];
    var activeSymbolPair = 'XAUUSD';
    var draftTimeframe = 'M1';
    var draftHours = 24;
    var draftBurst = 5;
    var draftMaxBasket = 10;
    var draftCooldownSec = 5;
    var draftSensitivity = 0.25;
    var lastRunConfig = null;

    // Non-intrusive button on Auto MT5 tab (kept compatible)
    var closeAllBtn = document.querySelector('.close-all-btn');
    if (closeAllBtn && closeAllBtn.parentNode && closeAllBtn.parentNode.parentNode) {
        var triggerWrap = closeAllBtn.parentNode;
        var launchBtn = document.createElement('button');
        launchBtn.id = 'pt-backtest-launch-btn';
        launchBtn.type = 'button';
        launchBtn.className = 'slate-btn';
        launchBtn.setAttribute('aria-label', 'Open Core Strategy Backtester');
        launchBtn.style.cssText = 'width:100%;margin-bottom:12px;padding:10px 12px;border-color:var(--red-soft-border);justify-content:center;font-size:12px;font-weight:800;';
        launchBtn.innerHTML = '<span style="color:var(--red-400);font-weight:900;">&#9201;</span><span>Core Strategy Backtester (Broker Candles)</span>';
        launchBtn.addEventListener('click', function () { openCoreStrategyBacktester(); });
        triggerWrap.parentNode.insertBefore(launchBtn, triggerWrap.nextSibling);
    }

    // Shadow DOM Backtester Modal (dark obsidian + crimson luminous style)
    var host = document.createElement('div');
    host.id = 'pt-backtest-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:9985;display:none;';
    var shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = [
        '<style>',
        '  *, *::before, *::after { box-sizing:border-box; }',
        '  .ov { position:fixed; inset:0; background:rgba(5,5,8,0.88); backdrop-filter:blur(8px); display:flex; align-items:center; justify-content:center; padding:10px; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; color:#f8fafc; }',
        '  .sheet { width:100%; max-width:460px; max-height:92vh; overflow-y:auto; background:#0d1018; border:1px solid rgba(255,42,60,0.42); border-radius:24px; padding:16px; box-shadow:0 24px 64px rgba(0,0,0,0.78), 0 0 28px rgba(255,42,60,0.16); }',
        '  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; }',
        '  .title { font-size:16px; font-weight:900; margin:0; color:#fff; letter-spacing:0.01em; }',
        '  .sub { font-size:11px; color:#94a3b8; margin:4px 0 12px; line-height:1.42; }',
        '  .close-btn { width:36px; height:36px; border-radius:999px; border:1px solid #334155; background:#181f2e; color:#fff; font-weight:900; cursor:pointer; flex-shrink:0; }',
        '  .sec-lbl { display:block; font-size:9.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin:0 0 5px; }',
        '  .chips { display:flex; gap:6px; margin-bottom:10px; }',
        '  .chip { flex:1; min-height:38px; padding:6px 6px; border-radius:10px; border:1px solid #232b3d; background:#080a10; color:#cbd5e1; font-size:11px; font-weight:800; cursor:pointer; }',
        '  .chip.active { border-color:#FF2A3C; background:rgba(255,42,60,0.18); color:#fff; }',
        '  .grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:10px; }',
        '  .grid-3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; margin-bottom:10px; }',
        '  .field { background:#080a10; border:1px solid #232b3d; border-radius:12px; padding:8px 10px; }',
        '  .inp, .sel { width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:13px; font-weight:800; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }',
        '  .sel { font-family:inherit; font-size:12px; font-weight:700; }',
        '  .sel option, .sel optgroup { background:#0d1018; color:#fff; }',
        '  .toggle-row { display:flex; align-items:center; justify-content:space-between; gap:8px; background:#080a10; border:1px solid #232b3d; border-radius:12px; padding:9px 11px; margin-bottom:12px; cursor:pointer; }',
        '  .cta { width:100%; min-height:48px; padding:11px 14px; border-radius:13px; border:none; cursor:pointer; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); box-shadow:0 6px 22px rgba(255,23,68,0.42); color:#fff; font-size:13px; font-weight:900; }',
        '  .cta:disabled { opacity:0.55; cursor:not-allowed; }',
        '  .apply-cta { width:100%; min-height:46px; padding:10px 14px; border-radius:13px; border:1px solid rgba(34,197,94,0.5); background:rgba(34,197,94,0.16); color:#4ade80; font-size:12.5px; font-weight:900; cursor:pointer; margin-top:10px; }',
        '  .btn-slate { width:100%; min-height:44px; padding:10px; border-radius:11px; border:1px solid #334155; background:#181f2e; color:#e2e8f0; font-size:12px; font-weight:800; cursor:pointer; }',
        '  .msg { font-size:11px; padding:9px 11px; border-radius:11px; margin-bottom:10px; display:none; line-height:1.4; }',
        '  .msg.err { display:block; background:rgba(255,23,68,0.15); border:1px solid rgba(255,59,92,0.45); color:#ff7a92; }',
        '  .msg.ok { display:block; background:rgba(34,197,94,0.14); border:1px solid rgba(34,197,94,0.38); color:#4ade80; }',
        '  .msg.warn { display:block; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.38); color:#fbbf24; }',
        '  .kpi-grid { display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px; margin:12px 0 10px; }',
        '  .kpi { background:#080a10; border:1px solid #232b3d; border-radius:13px; padding:9px 8px; }',
        '  .kpi-lbl { font-size:8.5px; text-transform:uppercase; color:#94a3b8; font-weight:800; letter-spacing:0.04em; }',
        '  .kpi-val { font-size:13.5px; font-weight:900; margin-top:3px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }',
        '  .kpi-sub { font-size:9px; color:#94a3b8; margin-top:2px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }',
        '  .pos { color:#4ade80; }',
        '  .neg { color:#ff5470; }',
        '  .chart-wrap { background:#080a10; border:1px solid #232b3d; border-radius:14px; padding:10px; margin-bottom:10px; }',
        '  .chart-hdr { font-size:10px; color:#94a3b8; font-weight:800; text-transform:uppercase; margin-bottom:6px; display:flex; justify-content:space-between; }',
        '  canvas { width:100%; height:116px; display:block; }',
        '  .trades-hdr { font-size:10px; font-weight:800; text-transform:uppercase; color:#94a3b8; margin:0 0 6px; display:flex; justify-content:space-between; }',
        '  .trades-box { background:#080a10; border:1px solid #232b3d; border-radius:14px; max-height:190px; overflow-y:auto; padding:4px 6px; }',
        '  .t-row { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:7px 6px; border-bottom:1px solid rgba(30,41,59,0.7); font-size:10.5px; }',
        '  .t-row:last-child { border-bottom:none; }',
        '  .t-meta { color:#94a3b8; font-size:9.5px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; margin-top:2px; }',
        '  .t-pill { font-size:9px; font-weight:900; padding:2px 6px; border-radius:6px; }',
        '  .t-buy { background:rgba(34,197,94,0.16); color:#4ade80; }',
        '  .t-sell { background:rgba(255,42,60,0.18); color:#ff6b81; }',
        '  .t-pnl { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-weight:900; font-size:11px; text-align:right; flex-shrink:0; }',
        '  .hidden { display:none !important; }',
        '</style>',
        '<div class="ov" id="bt-backdrop">',
        '  <div class="sheet">',
        '    <div class="row" style="margin-bottom:2px;">',
        '      <h3 class="title">Core Strategy Backtester</h3>',
        '      <button type="button" class="close-btn" id="bt-close" aria-label="Close Backtester">&#10005;</button>',
        '    </div>',
        '    <p class="sub">Powered by <strong>PipScalperCore</strong> (same tick-impulse + parallel staggered-TP + 0.9x ATR break-even algorithm as live trading) on real MT5 broker candles.</p>',
        '    <div id="bt-msg" class="msg"></div>',

        '    <div id="bt-disconnected-box" class="hidden" style="margin-bottom:10px;">',
        '      <button type="button" id="bt-open-login-btn" class="btn-slate">Login MT5 Account to Fetch Real Broker Candles</button>',
        '    </div>',

        '    <div id="bt-form">',
        '      <span class="sec-lbl">Core Symbol (Auto-Resolves to Broker Code)</span>',
        '      <div class="chips" id="bt-pair-chips">',
        '        <button type="button" class="chip active" data-pair="XAUUSD">XAUUSD</button>',
        '        <button type="button" class="chip" data-pair="BTCUSD">BTCUSD</button>',
        '        <button type="button" class="chip" data-pair="EURUSD">EURUSD</button>',
        '        <button type="button" class="chip" data-pair="GBPJPY">GBPJPY</button>',
        '      </div>',
        '      <div class="field" style="margin-bottom:10px;">',
        '        <label class="sec-lbl" for="bt-symbol" style="margin-bottom:3px;">Resolved Broker Instrument (<span id="bt-sym-count">0</span> synced)</label>',
        '        <select id="bt-symbol" class="sel"></select>',
        '      </div>',

        '      <div class="grid-2">',
        '        <div>',
        '          <span class="sec-lbl">Timeframe</span>',
        '          <div class="chips" style="margin-bottom:0;">',
        '            <button type="button" class="chip active" data-tf="M1">M1</button>',
        '            <button type="button" class="chip" data-tf="M5">M5</button>',
        '          </div>',
        '        </div>',
        '        <div>',
        '          <span class="sec-lbl">History Window</span>',
        '          <div class="chips" style="margin-bottom:0;">',
        '            <button type="button" class="chip" data-hours="6">6H</button>',
        '            <button type="button" class="chip" data-hours="12">12H</button>',
        '            <button type="button" class="chip active" data-hours="24">24H</button>',
        '            <button type="button" class="chip" data-hours="72">72H</button>',
        '          </div>',
        '        </div>',
        '      </div>',

        '      <div class="grid-2">',
        '        <div class="field"><label class="sec-lbl" for="bt-cap" style="margin-bottom:2px;">Starting Balance (<span id="bt-curr-code">USD</span>)</label><input id="bt-cap" class="inp" type="number" min="10" step="10" value="200"></div>',
        '        <div class="field"><label class="sec-lbl" for="bt-lot" style="margin-bottom:2px;">Lot Size / Order</label><input id="bt-lot" class="inp" type="number" step="0.01" min="0.01" max="50" value="0.01"></div>',
        '      </div>',

        '      <span class="sec-lbl">Orders per Parallel Burst</span>',
        '      <div class="chips">',
        '        <button type="button" class="chip" data-burst="3">3x</button>',
        '        <button type="button" class="chip active" data-burst="5">5x</button>',
        '        <button type="button" class="chip" data-burst="8">8x</button>',
        '        <button type="button" class="chip" data-burst="10">10x</button>',
        '      </div>',

        '      <div class="grid-2">',
        '        <div>',
        '          <span class="sec-lbl">Max Open Basket</span>',
        '          <div class="chips" style="margin-bottom:0;">',
        '            <button type="button" class="chip" data-basket="5">5</button>',
        '            <button type="button" class="chip active" data-basket="10">10</button>',
        '            <button type="button" class="chip" data-basket="15">15</button>',
        '            <button type="button" class="chip" data-basket="20">20</button>',
        '          </div>',
        '        </div>',
        '        <div>',
        '          <span class="sec-lbl">Burst Cooldown</span>',
        '          <div class="chips" style="margin-bottom:0;">',
        '            <button type="button" class="chip" data-cd="2">2s</button>',
        '            <button type="button" class="chip active" data-cd="5">5s</button>',
        '            <button type="button" class="chip" data-cd="15">15s</button>',
        '            <button type="button" class="chip" data-cd="30">30s</button>',
        '          </div>',
        '        </div>',
        '      </div>',

        '      <label class="toggle-row">',
        '        <div>',
        '          <div style="font-size:12px;font-weight:800;color:#fff;">Aggressive Both-Ways Scalper</div>',
        '          <div style="font-size:10px;color:#94a3b8;">Trade sharp M1 impulse reversals even against M5 EMA bias</div>',
        '        </div>',
        '        <input type="checkbox" id="bt-aggressive" style="width:20px;height:20px;accent-color:#FF2A3C;flex-shrink:0;">',
        '      </label>',

        '      <button type="button" id="bt-run-btn" class="cta">Run Core Strategy Backtest</button>',
        '    </div>',

        '    <div id="bt-results" class="hidden">',
        '      <div class="kpi-grid">',
        '        <div class="kpi"><div class="kpi-lbl">Net Profit</div><div class="kpi-val" id="res-net">$0.00</div><div class="kpi-sub" id="res-end-bal">End $0</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Account Growth</div><div class="kpi-val" id="res-growth">0.0%</div><div class="kpi-sub" id="res-start-bal">Start $200</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Win Rate</div><div class="kpi-val" id="res-winrate">0.0%</div><div class="kpi-sub" id="res-wl">0W / 0L</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Burst Trades</div><div class="kpi-val" id="res-trades">0</div><div class="kpi-sub" id="res-bursts">0 bursts</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Profit Factor</div><div class="kpi-val" id="res-pf">0.00</div><div class="kpi-sub">Gross P / L</div></div>',
        '        <div class="kpi"><div class="kpi-lbl">Max Drawdown</div><div class="kpi-val neg" id="res-dd">0.0%</div><div class="kpi-sub">Peak-to-Trough</div></div>',
        '      </div>',
        '      <div class="chart-wrap">',
        '        <div class="chart-hdr"><span>Equity Curve</span><span id="res-bars-meta">0 candles</span></div>',
        '        <canvas id="bt-canvas" width="400" height="116"></canvas>',
        '      </div>',
        '      <div class="trades-hdr"><span>Simulated Burst Trades</span><span id="res-cfg-meta">PipScalperCore</span></div>',
        '      <div id="bt-trades-list" class="trades-box"></div>',
        '      <button type="button" id="bt-apply-live-btn" class="apply-cta">Apply Settings to Live Scalper</button>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('\n');

    document.body.appendChild(host);

    function showMsg(text, kind) {
        var el = shadow.getElementById('bt-msg');
        if (!text) { el.className = 'msg'; el.textContent = ''; return; }
        el.className = 'msg ' + (kind || 'err');
        el.textContent = text;
    }

    function getAccountCurrency() {
        var m = window.PipTraderLatestMetrics;
        var conn = adapter.getConnectionInfo ? adapter.getConnectionInfo() : null;
        var cur = (m && m.currency) || (conn && conn.currency) || window.PipTraderAccountCurrency || 'USD';
        var sym = (m && m.currencySymbol) || (conn && conn.currencySymbol) || window.PipTraderCurrencySymbol || '$';
        return { code: cur, symbol: sym };
    }

    function selectChip(attr, val) {
        shadow.querySelectorAll('[' + attr + ']').forEach(function (btn) {
            btn.classList.toggle('active', String(btn.getAttribute(attr)) === String(val));
        });
    }

    function resolveSymbolCode(pair) {
        var found = adapter.resolveSymbol ? adapter.resolveSymbol(pair) : null;
        return (found && found.code) ? found.code : pair;
    }

    function populateBrokerDropdown(preferredPair) {
        var sel = shadow.getElementById('bt-symbol');
        sel.innerHTML = '';
        shadow.getElementById('bt-sym-count').textContent = String(cachedBrokerSymbols.length);

        var targetCode = resolveSymbolCode(preferredPair || activeSymbolPair);
        if (!cachedBrokerSymbols.length) {
            CORE_PAIRS.forEach(function (p) {
                var opt = document.createElement('option');
                opt.value = p;
                opt.textContent = p;
                sel.appendChild(opt);
            });
            sel.value = preferredPair || activeSymbolPair;
            return;
        }

        var groups = { Metals: [], Crypto: [], Forex: [], Indices: [] };
        cachedBrokerSymbols.forEach(function (s) {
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

        var hasTarget = cachedBrokerSymbols.some(function (s) { return s.code === targetCode; });
        if (hasTarget) sel.value = targetCode;
    }

    function syncControls(defaultPair) {
        var connected = adapter.isConnected();
        shadow.getElementById('bt-disconnected-box').classList.toggle('hidden', connected);
        shadow.getElementById('bt-run-btn').disabled = !connected;

        var st = window.PipTraderScalperSettings;
        var pair = defaultPair || (st && st.getEnabledSymbols ? st.getEnabledSymbols()[0] : 'XAUUSD') || 'XAUUSD';
        var canonical = CORE_PAIRS.indexOf(String(pair).toUpperCase()) !== -1 ? String(pair).toUpperCase() : 'XAUUSD';
        activeSymbolPair = canonical;
        selectChip('data-pair', canonical);

        var sCfg = st ? st.getForSymbol(canonical) : { lotSize: 0.01, burstCount: 5, maxOpenBasket: 10, burstCooldownSec: 5, tickSensitivity: 0.25, aggressiveBothWays: false };
        draftBurst = sCfg.burstCount || 5;
        draftMaxBasket = sCfg.maxOpenBasket || 10;
        draftCooldownSec = sCfg.burstCooldownSec || 5;
        draftSensitivity = sCfg.tickSensitivity || 0.25;

        selectChip('data-burst', [3, 5, 8, 10].indexOf(draftBurst) !== -1 ? draftBurst : 5);
        selectChip('data-basket', [5, 10, 15, 20].indexOf(draftMaxBasket) !== -1 ? draftMaxBasket : 10);
        selectChip('data-cd', [2, 5, 15, 30].indexOf(draftCooldownSec) !== -1 ? draftCooldownSec : 5);
        shadow.getElementById('bt-lot').value = Number(sCfg.lotSize || 0.01).toFixed(2);
        shadow.getElementById('bt-aggressive').checked = Boolean(sCfg.aggressiveBothWays);

        var curr = getAccountCurrency();
        shadow.getElementById('bt-curr-code').textContent = curr.code;
        var m = window.PipTraderLatestMetrics;
        var conn = adapter.getConnectionInfo ? adapter.getConnectionInfo() : null;
        var liveBal = (m && m.balance > 0) ? m.balance : ((conn && conn.balance > 0) ? conn.balance : 200);
        shadow.getElementById('bt-cap').value = String(Number(liveBal.toFixed(2)));

        if (!connected) {
            cachedBrokerSymbols = [];
            populateBrokerDropdown(canonical);
            showMsg('Connect your MT5 account first so the Core Strategy Backtester can load real historical candles.', 'warn');
            return;
        }

        cachedBrokerSymbols = adapter.getCachedSymbols ? adapter.getCachedSymbols() : [];
        if (cachedBrokerSymbols.length) {
            populateBrokerDropdown(canonical);
            showMsg('Ready • Connected to ' + (conn ? conn.server : 'MT5') + ' (' + cachedBrokerSymbols.length + ' symbols).', 'ok');
        } else {
            populateBrokerDropdown(canonical);
            adapter.getAvailableSymbols().then(function (list) {
                cachedBrokerSymbols = list || [];
                populateBrokerDropdown(canonical);
            }).catch(function () {});
        }
    }

    function drawEquityCurve(points, startBal) {
        var canvas = shadow.getElementById('bt-canvas');
        if (!canvas || !canvas.getContext) return;
        var ctx = canvas.getContext('2d');
        var w = canvas.width;
        var h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        if (!points || points.length < 2) {
            ctx.fillStyle = '#64748b';
            ctx.font = '11px monospace';
            ctx.fillText('Not enough simulated trades for equity curve.', 12, h / 2);
            return;
        }

        var minVal = Math.min.apply(null, points.concat([startBal]));
        var maxVal = Math.max.apply(null, points.concat([startBal]));
        if (maxVal === minVal) { maxVal += 10; minVal -= 10; }
        var pad = 10;
        var spanX = w - pad * 2;
        var spanY = h - pad * 2;

        var baseY = h - pad - ((startBal - minVal) / (maxVal - minVal)) * spanY;
        ctx.strokeStyle = 'rgba(148,163,184,0.3)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(pad, baseY);
        ctx.lineTo(w - pad, baseY);
        ctx.stroke();
        ctx.setLineDash([]);

        var isPos = points[points.length - 1] >= startBal;
        var strokeCol = isPos ? '#4ade80' : '#ff2a3c';
        var fillGrad = ctx.createLinearGradient(0, pad, 0, h - pad);
        fillGrad.addColorStop(0, isPos ? 'rgba(74,222,128,0.28)' : 'rgba(255,42,60,0.28)');
        fillGrad.addColorStop(1, 'rgba(0,0,0,0.01)');

        ctx.beginPath();
        for (var i = 0; i < points.length; i++) {
            var x = pad + (i / (points.length - 1)) * spanX;
            var y = h - pad - ((points[i] - minVal) / (maxVal - minVal)) * spanY;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.lineTo(w - pad, h - pad);
        ctx.lineTo(pad, h - pad);
        ctx.closePath();
        ctx.fillStyle = fillGrad;
        ctx.fill();
    }

    function fmtTs(ms) {
        try {
            var d = new Date(ms);
            return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
                d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch (_) { return ''; }
    }

    function renderResults(res, runCfg) {
        var curr = getAccountCurrency();
        var sym = curr.symbol;
        var core = window.PipScalperCore;
        var dec = core ? core.inferSymbolMeta(res.symbol).decimals : 2;

        shadow.getElementById('bt-results').classList.remove('hidden');

        var netEl = shadow.getElementById('res-net');
        netEl.textContent = (res.netProfit >= 0 ? '+' : '-') + sym + Math.abs(res.netProfit).toFixed(2);
        netEl.className = 'kpi-val ' + (res.netProfit >= 0 ? 'pos' : 'neg');
        shadow.getElementById('res-end-bal').textContent = 'End ' + sym + res.endingBalance.toFixed(2);

        var growEl = shadow.getElementById('res-growth');
        growEl.textContent = (res.accountGrowthPct >= 0 ? '+' : '') + res.accountGrowthPct.toFixed(1) + '%';
        growEl.className = 'kpi-val ' + (res.accountGrowthPct >= 0 ? 'pos' : 'neg');
        shadow.getElementById('res-start-bal').textContent = 'Start ' + sym + res.startingBalance.toFixed(2);

        shadow.getElementById('res-winrate').textContent = res.winRatePct.toFixed(1) + '%';
        shadow.getElementById('res-wl').textContent = res.wins + 'W / ' + res.losses + 'L';
        shadow.getElementById('res-trades').textContent = String(res.totalBurstTrades);
        shadow.getElementById('res-bursts').textContent = res.totalBursts + ' parallel bursts';
        shadow.getElementById('res-pf').textContent = res.profitFactor.toFixed(2);
        shadow.getElementById('res-dd').textContent = '-' + res.maxDrawdownPct.toFixed(1) + '%';

        shadow.getElementById('res-bars-meta').textContent = res.symbol + ' ' + res.timeframe + ' • ' + res.barsTested + ' bars';
        shadow.getElementById('res-cfg-meta').textContent = runCfg.burstCount + 'x Burst • ' + runCfg.lotSize.toFixed(2) + ' lot' + (runCfg.aggressiveBothWays ? ' • Both-Ways' : '');

        drawEquityCurve(res.equityCurve, res.startingBalance);

        var listEl = shadow.getElementById('bt-trades-list');
        listEl.innerHTML = '';
        if (!res.trades.length) {
            var empty = document.createElement('div');
            empty.style.cssText = 'padding:16px;text-align:center;color:#94a3b8;font-size:11px;';
            empty.textContent = 'No qualifying impulse bursts triggered in this window. Try 24H/72H or enable Aggressive Both-Ways.';
            listEl.appendChild(empty);
            return;
        }

        res.trades.slice(0, 100).forEach(function (t) {
            var row = document.createElement('div');
            row.className = 't-row';

            var left = document.createElement('div');
            var top = document.createElement('div');
            top.style.cssText = 'display:flex;align-items:center;gap:5px;flex-wrap:wrap;';

            var sidePill = document.createElement('span');
            sidePill.className = 't-pill ' + (t.side === 'BUY' ? 't-buy' : 't-sell');
            sidePill.textContent = 'B' + t.burstId + ' ' + t.side + ' ' + t.lot.toFixed(2);

            var reasonSpan = document.createElement('span');
            reasonSpan.style.cssText = 'font-weight:800;color:#e2e8f0;';
            reasonSpan.textContent = t.reason;

            top.appendChild(sidePill);
            top.appendChild(reasonSpan);

            var metaLine = document.createElement('div');
            metaLine.className = 't-meta';
            metaLine.textContent = t.entry.toFixed(dec) + ' -> ' + t.exit.toFixed(dec) + ' • ' + fmtTs(t.closeTime);

            left.appendChild(top);
            left.appendChild(metaLine);

            var right = document.createElement('div');
            right.className = 't-pnl ' + (t.pnl >= 0 ? 'pos' : 'neg');
            right.textContent = (t.pnl >= 0 ? '+' : '-') + sym + Math.abs(t.pnl).toFixed(2);

            row.appendChild(left);
            row.appendChild(right);
            listEl.appendChild(row);
        });
    }

    function openCoreStrategyBacktester(defaultPair) {
        showMsg('', '');
        syncControls(defaultPair);
        host.style.display = 'block';
    }

    function closeCoreStrategyBacktester() {
        host.style.display = 'none';
    }

    window.openCoreStrategyBacktester = openCoreStrategyBacktester;
    window.openBacktestModal = openCoreStrategyBacktester;

    var prevBackHandler = window.handleAndroidBack;
    window.handleAndroidBack = function () {
        if (host.style.display === 'block') {
            closeCoreStrategyBacktester();
            return 'handled';
        }
        return typeof prevBackHandler === 'function' ? prevBackHandler() : 'exit';
    };

    shadow.getElementById('bt-close').addEventListener('click', closeCoreStrategyBacktester);
    shadow.getElementById('bt-backdrop').addEventListener('click', function (e) {
        if (e.target === shadow.getElementById('bt-backdrop')) closeCoreStrategyBacktester();
    });
    shadow.getElementById('bt-open-login-btn').addEventListener('click', function () {
        closeCoreStrategyBacktester();
        if (typeof window.openMt5LoginModal === 'function') window.openMt5LoginModal();
    });

    shadow.querySelectorAll('[data-pair]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            activeSymbolPair = btn.getAttribute('data-pair') || 'XAUUSD';
            selectChip('data-pair', activeSymbolPair);
            populateBrokerDropdown(activeSymbolPair);
        });
    });
    shadow.querySelectorAll('[data-tf]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            draftTimeframe = btn.getAttribute('data-tf') || 'M1';
            selectChip('data-tf', draftTimeframe);
        });
    });
    shadow.querySelectorAll('[data-hours]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            draftHours = Number(btn.getAttribute('data-hours')) || 24;
            selectChip('data-hours', draftHours);
        });
    });
    shadow.querySelectorAll('[data-burst]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            draftBurst = Number(btn.getAttribute('data-burst')) || 5;
            selectChip('data-burst', draftBurst);
        });
    });
    shadow.querySelectorAll('[data-basket]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            draftMaxBasket = Number(btn.getAttribute('data-basket')) || 10;
            selectChip('data-basket', draftMaxBasket);
        });
    });
    shadow.querySelectorAll('[data-cd]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            draftCooldownSec = Number(btn.getAttribute('data-cd')) || 5;
            selectChip('data-cd', draftCooldownSec);
        });
    });

    shadow.getElementById('bt-run-btn').addEventListener('click', function () {
        var core = window.PipScalperCore;
        if (!core || typeof core.runHistoricalBacktest !== 'function') {
            showMsg('PipScalperCore module not loaded.', 'err');
            return;
        }
        if (!adapter.isConnected()) {
            showMsg('Connect your MT5 account first to fetch real historical candles.', 'err');
            return;
        }
        var resolvedSymbol = shadow.getElementById('bt-symbol').value || resolveSymbolCode(activeSymbolPair);
        var startBal = Math.max(10, parseFloat(shadow.getElementById('bt-cap').value) || 200);
        var lotSize = Math.max(0.01, parseFloat(shadow.getElementById('bt-lot').value) || 0.01);
        var aggressive = Boolean(shadow.getElementById('bt-aggressive').checked);
        var curr = getAccountCurrency();

        var btn = shadow.getElementById('bt-run-btn');
        btn.disabled = true;
        btn.textContent = 'Fetching Real Broker Candles...';
        showMsg('Fetching ' + resolvedSymbol + ' (' + draftTimeframe + ', ' + draftHours + 'H) via TickerAll proxy...', 'ok');

        var primaryReq = adapter.getHistoricalCandles({ symbol: resolvedSymbol, timeframe: draftTimeframe, hours: draftHours });
        var m5Req = draftTimeframe === 'M1'
            ? adapter.getHistoricalCandles({ symbol: resolvedSymbol, timeframe: 'M5', hours: Math.max(draftHours, 12) }).catch(function () { return []; })
            : Promise.resolve([]);

        Promise.all([primaryReq, m5Req])
            .then(function (arr) {
                var candles = arr[0] || [];
                var m5Candles = arr[1] || [];
                if (candles.length < 22) {
                    throw new Error('Broker returned only ' + candles.length + ' candles (need >= 22). Try a longer History Window (24H or 72H).');
                }
                var runCfg = {
                    canonicalPair: activeSymbolPair,
                    resolvedSymbol: resolvedSymbol,
                    timeframe: draftTimeframe,
                    hours: draftHours,
                    startingBalance: startBal,
                    lotSize: lotSize,
                    burstCount: draftBurst,
                    maxOpenBasket: draftMaxBasket,
                    burstCooldownSec: draftCooldownSec,
                    tickSensitivity: draftSensitivity,
                    aggressiveBothWays: aggressive,
                    currency: curr.code
                };
                lastRunConfig = runCfg;

                var result = core.runHistoricalBacktest({
                    candles: candles,
                    m5Candles: m5Candles,
                    symbolCode: resolvedSymbol,
                    timeframe: draftTimeframe,
                    startingBalance: startBal,
                    lotSize: lotSize,
                    burstCount: draftBurst,
                    maxOpenBasket: draftMaxBasket,
                    burstCooldownSec: draftCooldownSec,
                    tickSensitivity: draftSensitivity,
                    aggressiveBothWays: aggressive,
                    currency: curr.code
                });
                renderResults(result, runCfg);
                showMsg(
                    'Backtest complete on ' + candles.length + ' real ' + draftTimeframe + ' candles (' + resolvedSymbol + ') via PipScalperCore.',
                    'ok'
                );
            })
            .catch(function (err) {
                showMsg('Backtest failed: ' + ((err && err.message) || 'Could not fetch historical candles.'), 'err');
            })
            .finally(function () {
                btn.disabled = false;
                btn.textContent = 'Run Core Strategy Backtest';
            });
    });

    shadow.getElementById('bt-apply-live-btn').addEventListener('click', function () {
        var st = window.PipTraderScalperSettings;
        if (!st || !lastRunConfig) return;
        st.updateSymbol(lastRunConfig.canonicalPair || lastRunConfig.resolvedSymbol, {
            enabled: true,
            lotSize: lastRunConfig.lotSize,
            burstCount: lastRunConfig.burstCount,
            maxOpenBasket: lastRunConfig.maxOpenBasket,
            burstCooldownSec: lastRunConfig.burstCooldownSec,
            tickSensitivity: lastRunConfig.tickSensitivity,
            aggressiveBothWays: lastRunConfig.aggressiveBothWays
        });
        var eaLot = document.getElementById('ea-lot');
        if (eaLot) eaLot.value = lastRunConfig.lotSize.toFixed(2);
        showMsg(
            'Applied to Live Scalper: ' + lastRunConfig.resolvedSymbol + ' • ' +
            lastRunConfig.burstCount + 'x Parallel • ' + lastRunConfig.lotSize.toFixed(2) + ' lot • ' +
            lastRunConfig.burstCooldownSec + 's CD' + (lastRunConfig.aggressiveBothWays ? ' • Both-Ways ON' : ''),
            'ok'
        );
        if (typeof window.showToast === 'function') {
            window.showToast('Backtest settings applied to Live PIP SCALPER AI');
        }
    });
})();
