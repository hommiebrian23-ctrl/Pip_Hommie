/**
 * ============================================================================
 * PIPTRADER AI — PITCH-BLACK & CRIMSON BULLISH LANDING PAGE (landingPage.js)
 * ============================================================================
 * Wraps the entry point for shared web links using a Shadow DOM overlay so the
 * existing trading app's HTML, CSS, layout, themes, MT5 bridge, and robot
 * engine remain 100% untouched.
 *
 * AUTOMATIC BYPASS / APK WRAPPER DETECTION:
 * - Installed Android APK (native WebView / Capacitor / __PIPTRADER_NATIVE_APK__)
 * - Trusted Web Activity (document.referrer includes 'android-app://')
 * - Standalone PWA (display-mode: standalone / window-controls-overlay)
 * - Direct URL override (?app=true)
 * ============================================================================
 */
(function initLandingPageWrapper() {
    'use strict';

    function isNativeApkWrapper() {
        if (window.__PIPTRADER_NATIVE_APK__ === true) return true;
        if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) {
            return true;
        }
        if (
            window.AndroidAiBridge &&
            typeof window.AndroidAiBridge.isNativeApk === 'function' &&
            window.AndroidAiBridge.isNativeApk() === true
        ) {
            return true;
        }
        if (document.referrer && document.referrer.indexOf('android-app://') !== -1) {
            return true;
        }
        var ua = (navigator && navigator.userAgent) || '';
        if (/;\s*wv\)/i.test(ua)) return true;
        return false;
    }

    function isStandaloneMode() {
        try {
            if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
            if (window.matchMedia && window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
        } catch (_) {}
        if (window.navigator && window.navigator.standalone === true) return true;
        return false;
    }

    function isInstalledAppOrBypass() {
        try {
            var params = new URLSearchParams(window.location.search || '');
            if (params.get('landing') === 'true') return false;
            if (params.get('app') === 'true') return true;
        } catch (_) {}

        if (isNativeApkWrapper() || isStandaloneMode()) return true;

        try {
            if (
                localStorage.getItem('piptrader_installed') === 'true' ||
                localStorage.getItem('pip_hommie_installed') === 'true'
            ) {
                return true;
            }
        } catch (_) {}

        return false;
    }

    // Register lightweight PWA Service Worker on web browsers (skip inside native Android APK)
    (function registerPwaServiceWorker() {
        if (!isNativeApkWrapper() && 'serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
            window.addEventListener('load', function () {
                navigator.serviceWorker.register('./sw.js').catch(function () {});
            });
        }
    })();

    // Capture browser's beforeinstallprompt early so Windows/Desktop install button is always ready
    var deferredInstallPrompt = null;
    window.addEventListener('beforeinstallprompt', function (event) {
        event.preventDefault();
        deferredInstallPrompt = event;
    });

    // Immediately bypass when running inside the installed Android APK / TWA / Desktop PWA
    if (isInstalledAppOrBypass()) {
        return;
    }

    var config = window.PipTraderConfig || {
        APK_DOWNLOAD_URL: 'PASTE_YOUR_APK_DOWNLOAD_LINK_HERE',
        hasConfiguredApkUrl: function () { return false; }
    };

    var hideApkButton = isNativeApkWrapper() || isStandaloneMode();

    var host = document.createElement('div');
    host.id = 'pt-landing-wrapper';
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '9999';
    host.style.overflowY = 'auto';
    host.style.background = '#050505';

    var shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = [
        '<style>',
        '  *, *::before, *::after { box-sizing: border-box; }',
        '  :host { display: block; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #f4f4f5; }',
        '  .lp-root {',
        '    min-height: 100vh;',
        '    background:',
        '      radial-gradient(circle at 50% 14%, rgba(220, 38, 38, 0.25) 0%, rgba(220, 38, 38, 0.08) 32%, transparent 60%),',
        '      radial-gradient(ellipse at 50% 100%, rgba(220, 38, 38, 0.25) 0%, rgba(153, 27, 27, 0.08) 34%, transparent 62%),',
        '      #050505;',
        '    padding: 24px 16px 56px;',
        '  }',
        '  .lp-shell { max-width: 960px; margin: 0 auto; }',
        '  .lp-hero {',
        '    position: relative;',
        '    text-align: center;',
        '    padding: 36px 20px 38px;',
        '    border-radius: 26px;',
        '    background: radial-gradient(circle at 50% 24%, rgba(220, 38, 38, 0.18) 0%, rgba(13, 13, 13, 0.96) 64%);',
        '    border: 1px solid rgba(127, 29, 29, 0.65);',
        '    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.85), 0 0 42px rgba(220, 38, 38, 0.16);',
        '    margin-bottom: 26px;',
        '  }',
        '  .lp-brand-center {',
        '    display: flex;',
        '    flex-direction: column;',
        '    align-items: center;',
        '    justify-content: center;',
        '    margin-bottom: 18px;',
        '  }',
        '  .lp-bull-frame {',
        '    width: 176px;',
        '    height: 108px;',
        '    border-radius: 20px;',
        '    overflow: hidden;',
        '    background: #050505;',
        '    border: 1.5px solid rgba(239, 68, 68, 0.65);',
        '    box-shadow: 0 0 32px rgba(220, 38, 38, 0.42);',
        '    margin-bottom: 14px;',
        '  }',
        '  .lp-bull-frame img { width: 100%; height: 100%; object-fit: cover; display: block; }',
        '  .lp-wordmark {',
        '    display: inline-flex;',
        '    align-items: baseline;',
        '    justify-content: center;',
        '    font-style: italic;',
        '    font-weight: 900;',
        '    letter-spacing: -0.03em;',
        '    line-height: 0.95;',
        '  }',
        '  .lp-pip { font-size: clamp(32px, 6vw, 46px); color: #EF4444; text-shadow: 0 0 20px rgba(239, 68, 68, 0.55); }',
        '  .lp-trader { font-size: clamp(32px, 6vw, 46px); color: #FFFFFF; }',
        '  .lp-ai-box {',
        '    display: inline-flex;',
        '    flex-direction: column;',
        '    align-items: flex-end;',
        '    margin-left: 3px;',
        '    line-height: 0.88;',
        '  }',
        '  .lp-ai { font-size: clamp(39px, 7.2vw, 56px); color: #EF4444; text-shadow: 0 0 24px rgba(239, 68, 68, 0.72); }',
        '  .lp-trails {',
        '    display: flex;',
        '    flex-direction: column;',
        '    align-items: flex-end;',
        '    gap: 2.5px;',
        '    width: 56px;',
        '    margin-top: 2px;',
        '  }',
        '  .lp-trails span {',
        '    display: block;',
        '    height: 2.6px;',
        '    border-radius: 999px;',
        '    background: linear-gradient(90deg, rgba(239, 68, 68, 0) 0%, #DC2626 55%, #EF4444 100%);',
        '  }',
        '  .lp-trails span:nth-child(1) { width: 56px; }',
        '  .lp-trails span:nth-child(2) { width: 42px; }',
        '  .lp-trails span:nth-child(3) { width: 28px; }',
        '  .lp-tagline {',
        '    font-size: 11px;',
        '    font-weight: 800;',
        '    font-style: italic;',
        '    letter-spacing: 0.22em;',
        '    text-transform: uppercase;',
        '    color: #D4D4D8;',
        '    margin-top: 10px;',
        '  }',
        '  .lp-tagline b { color: #EF4444; margin: 0 5px; }',
        '  .lp-status-row {',
        '    display: inline-flex;',
        '    flex-wrap: wrap;',
        '    align-items: center;',
        '    justify-content: center;',
        '    gap: 8px;',
        '    margin-bottom: 18px;',
        '  }',
        '  .lp-pill {',
        '    display: inline-flex;',
        '    align-items: center;',
        '    gap: 7px;',
        '    padding: 5px 13px;',
        '    border-radius: 999px;',
        '    font-size: 11px;',
        '    font-weight: 700;',
        '    background: rgba(220, 38, 38, 0.14);',
        '    border: 1px solid rgba(239, 68, 68, 0.45);',
        '    color: #FCA5A5;',
        '  }',
        '  .lp-pill-green {',
        '    background: rgba(34, 197, 94, 0.12);',
        '    border: 1px solid rgba(34, 197, 94, 0.42);',
        '    color: #4ADE80;',
        '  }',
        '  .lp-dot-green {',
        '    width: 7px; height: 7px; border-radius: 999px; background: #22C55E;',
        '    box-shadow: 0 0 10px rgba(34, 197, 94, 0.9);',
        '  }',
        '  .lp-dot-red {',
        '    width: 7px; height: 7px; border-radius: 999px; background: #EF4444;',
        '    box-shadow: 0 0 10px rgba(239, 68, 68, 0.9);',
        '  }',
        '  .lp-subtitle {',
        '    font-size: 14.5px; line-height: 1.65; color: #A1A1AA; max-width: 590px; margin: 0 auto 26px;',
        '  }',
        '  .lp-cta-row {',
        '    display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px;',
        '  }',
        '  .lp-btn-apk {',
        '    position: relative;',
        '    display: inline-flex; align-items: center; justify-content: center; gap: 9px;',
        '    padding: 14px 26px; border-radius: 14px;',
        '    border: 1px solid #EF4444;',
        '    background: linear-gradient(180deg, #DC2626 0%, #991B1B 100%);',
        '    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 0 25px rgba(239, 68, 68, 0.5);',
        '    color: #FFFFFF; font-size: 14px; font-weight: 800; min-height: 50px; cursor: pointer;',
        '    transition: transform 0.15s ease, box-shadow 0.2s ease, filter 0.2s ease;',
        '  }',
        '  .lp-btn-apk:hover {',
        '    filter: brightness(1.08);',
        '    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 0 34px rgba(239, 68, 68, 0.72);',
        '    transform: translateY(-1px);',
        '  }',
        '  .lp-btn-web {',
        '    display: inline-flex; align-items: center; justify-content: center; gap: 8px;',
        '    padding: 14px 24px; border-radius: 14px; cursor: pointer;',
        '    background: #111111;',
        '    border: 1px solid rgba(220, 38, 38, 0.7);',
        '    color: #FFFFFF; font-size: 14px; font-weight: 800; min-height: 50px;',
        '    transition: color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;',
        '  }',
        '  .lp-btn-web:hover {',
        '    color: #EF4444;',
        '    border-color: #EF4444;',
        '    background: #160909;',
        '    box-shadow: 0 0 18px rgba(220, 38, 38, 0.28);',
        '  }',
        '  .lp-btn-pc {',
        '    display: inline-flex; align-items: center; justify-content: center; gap: 8px;',
        '    padding: 14px 20px; border-radius: 14px; cursor: pointer;',
        '    background: #0D0D0D;',
        '    border: 1px solid rgba(127, 29, 29, 0.7);',
        '    color: #E4E4E7; font-size: 13.5px; font-weight: 700; min-height: 50px;',
        '    transition: color 0.18s ease, border-color 0.18s ease;',
        '  }',
        '  .lp-btn-pc:hover { color: #EF4444; border-color: #EF4444; }',
        '  .lp-notice {',
        '    margin: 14px auto 0; max-width: 520px; font-size: 12px; color: #4ADE80;',
        '    background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.35);',
        '    border-radius: 12px; padding: 9px 12px; display: none;',
        '  }',
        '  .lp-section-title {',
        '    font-size: 16px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase;',
        '    color: #FFFFFF; margin: 28px 0 14px; display: flex; align-items: center; gap: 8px;',
        '  }',
        '  .lp-section-bar { width: 4px; height: 18px; border-radius: 999px; background: linear-gradient(180deg, #EF4444, #991B1B); }',
        '  .lp-grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; }',
        '  .lp-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }',
        '  .lp-card {',
        '    background: #0D0D0D;',
        '    border: 1px solid rgba(127, 29, 29, 0.5);',
        '    border-radius: 20px;',
        '    padding: 20px;',
        '    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);',
        '    transition: border-color 0.2s ease, box-shadow 0.2s ease;',
        '  }',
        '  .lp-card:hover { border-color: rgba(239, 68, 68, 0.65); box-shadow: 0 12px 32px rgba(220, 38, 38, 0.14); }',
        '  .lp-card-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }',
        '  .lp-card-icon {',
        '    width: 38px; height: 38px; border-radius: 11px;',
        '    display: flex; align-items: center; justify-content: center;',
        '    background: rgba(220, 38, 38, 0.14); border: 1px solid rgba(239, 68, 68, 0.4); color: #EF4444;',
        '  }',
        '  .lp-card-icon.bull-green {',
        '    background: rgba(34, 197, 94, 0.12); border-color: rgba(34, 197, 94, 0.4); color: #22C55E;',
        '  }',
        '  .lp-card-tag {',
        '    font-size: 9.5px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase;',
        '    padding: 3px 8px; border-radius: 999px;',
        '    background: rgba(220, 38, 38, 0.14); border: 1px solid rgba(239, 68, 68, 0.35); color: #FCA5A5;',
        '  }',
        '  .lp-card-tag.bull-green {',
        '    background: rgba(34, 197, 94, 0.12); border-color: rgba(34, 197, 94, 0.35); color: #4ADE80;',
        '  }',
        '  .lp-card-title { font-size: 14.5px; font-weight: 800; margin: 0 0 6px; color: #FFFFFF; }',
        '  .lp-card-body { font-size: 12.5px; line-height: 1.6; color: #A1A1AA; margin: 0; }',
        '  .lp-step-num {',
        '    display: inline-flex; align-items: center; justify-content: center;',
        '    width: 30px; height: 30px; border-radius: 9px; margin-bottom: 10px;',
        '    background: rgba(220, 38, 38, 0.16); border: 1px solid rgba(239, 68, 68, 0.45);',
        '    color: #EF4444; font-size: 12px; font-weight: 900;',
        '  }',
        '  .lp-footer {',
        '    margin-top: 32px; padding-top: 18px;',
        '    border-top: 1px solid rgba(127, 29, 29, 0.4);',
        '    text-align: center; font-size: 11.5px; color: #71717A;',
        '  }',
        '  .hidden { display: none !important; }',
        '</style>',
        '<div class="lp-root">',
        '  <div class="lp-shell">',
        '    <section class="lp-hero">',
        '      <div class="lp-brand-center">',
        '        <div class="lp-bull-frame">',
        '          <img src="./icons/brand-bull-mark.png" alt="PipTraderAI Charging Red Bull Logo">',
        '        </div>',
        '        <div class="lp-wordmark" aria-label="PipTraderAI">',
        '          <span class="lp-pip">Pip</span><span class="lp-trader">Trader</span>',
        '          <span class="lp-ai-box">',
        '            <span class="lp-ai">AI</span>',
        '            <span class="lp-trails" aria-hidden="true"><span></span><span></span><span></span></span>',
        '          </span>',
        '        </div>',
        '        <div class="lp-tagline">TRADE SMARTER <b>&bull;</b> PROFIT HIGHER</div>',
        '      </div>',
        '      <div class="lp-status-row">',
        '        <span class="lp-pill lp-pill-green"><span class="lp-dot-green"></span><span>TickerAll Cloud MT5 Ready</span></span>',
        '        <span class="lp-pill"><span class="lp-dot-red"></span><span>1M / 5M Automated Scalper</span></span>',
        '      </div>',
        '      <p class="lp-subtitle">Connect your MetaTrader 5 Demo or Live broker via your self-hosted MT5 Bridge, scan live OHLCV candles, and run PipTraderAI automated scalping with built-in risk controls.</p>',
        '      <div class="lp-cta-row">',
        '        <button type="button" id="lp-download-btn" class="lp-btn-apk' + (hideApkButton ? ' hidden' : '') + '">',
        '          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 16V9a7 7 0 0 1 14 0v7"></path><path d="M3 16h18"></path><line x1="8" y1="3" x2="9.5" y2="5.5"></line><line x1="16" y1="3" x2="14.5" y2="5.5"></line><path d="M12 11v8"></path><polyline points="9 16 12 19 15 16"></polyline></svg>',
        '          <span>Download Android APK</span>',
        '        </button>',
        '        <button type="button" id="lp-open-web-btn" class="lp-btn-web">',
        '          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>',
        '          <span>Launch Web App</span>',
        '        </button>',
        '        <button type="button" id="lp-install-pc-btn" class="lp-btn-pc">',
        '          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>',
        '          <span>Install PC App</span>',
        '        </button>',
        '      </div>',
        '      <div id="lp-download-notice" class="lp-notice"></div>',
        '    </section>',
        '    <h2 class="lp-section-title"><span class="lp-section-bar"></span>Core Trading Engine</h2>',
        '    <div class="lp-grid-3">',
        '      <div class="lp-card">',
        '        <div class="lp-card-head">',
        '          <div class="lp-card-icon"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="7" rx="2"></rect><rect x="2" y="14" width="20" height="7" rx="2"></rect><line x1="6" y1="6.5" x2="6.01" y2="6.5"></line><line x1="6" y1="17.5" x2="6.01" y2="17.5"></line></svg></div>',
        '          <span class="lp-card-tag bull-green">LOW LATENCY</span>',
        '        </div>',
        '        <h3 class="lp-card-title">MT5 Bridge Connection</h3>',
        '        <p class="lp-card-body">Direct TickerAll Cloudflare Worker proxy integration with live account equity, open tickets, dynamic symbols, and idempotent order execution.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-card-head">',
        '          <div class="lp-card-icon bull-green"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="4" x2="6" y2="20"></line><rect x="4" y="8" width="4" height="7" rx="1"></rect><line x1="12" y1="3" x2="12" y2="19"></line><rect x="10" y="6" width="4" height="8" rx="1"></rect><line x1="18" y1="5" x2="18" y2="21"></line><rect x="16" y="10" width="4" height="6" rx="1"></rect></svg></div>',
        '          <span class="lp-card-tag">EMA • RSI</span>',
        '        </div>',
        '        <h3 class="lp-card-title">Automated Scalping Robot</h3>',
        '        <p class="lp-card-body">Continuously evaluates M1 &amp; M5 OHLCV candles across Gold, Forex, Crypto, and Indices with dry-run signal checks before going live.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-card-head">',
        '          <div class="lp-card-icon"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg></div>',
        '          <span class="lp-card-tag bull-green">LIVE TICKS</span>',
        '        </div>',
        '        <h3 class="lp-card-title">Real-Time Execution</h3>',
        '        <p class="lp-card-body">Dispatches instant BUY and SELL orders with Stop Loss, Take Profit, break-even SL protection, and live position PnL sync.</p>',
        '      </div>',
        '    </div>',
        '    <h2 class="lp-section-title"><span class="lp-section-bar"></span>Get Started in 4 Steps</h2>',
        '    <div class="lp-grid-2">',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">01</div>',
        '        <h3 class="lp-card-title">Download the Android APK or Launch Web</h3>',
        '        <p class="lp-card-body">Install PipTraderAI on Android using the glowing red APK button above, install on PC, or open the Web Terminal immediately.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">02</div>',
        '        <h3 class="lp-card-title">Verify Your TickerAll Account ID</h3>',
        '        <p class="lp-card-body">PipTraderAI connects automatically through your TickerAll Cloudflare Worker proxy with server-side authentication.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">03</div>',
        '        <h3 class="lp-card-title">Confirm Live Account Sync</h3>',
        '        <p class="lp-card-body">Check the green Connected indicator to view live balance, equity, margin, and open positions or update your Account ID in Settings.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">04</div>',
        '        <h3 class="lp-card-title">Activate the Scalping Robot</h3>',
        '        <p class="lp-card-body">Pick your broker symbol and lot size, toggle Auto-Trade ON when ready, and monitor live tickets and historical backtests.</p>',
        '      </div>',
        '    </div>',
        '    <p class="lp-footer">PipTraderAI — Trade Smarter • Profit Higher. Trading leveraged markets involves risk; verify settings on Demo first.</p>',
        '  </div>',
        '</div>'
    ].join('\n');

    function enterTradingApp() {
        if (host.parentNode) {
            host.parentNode.removeChild(host);
        }
    }

    function handleDownloadClick() {
        var noticeEl = shadow.getElementById('lp-download-notice');
        if (config.hasConfiguredApkUrl && config.hasConfiguredApkUrl()) {
            noticeEl.style.display = 'none';
            window.open(config.APK_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
        } else {
            noticeEl.textContent =
                'Mobile app download is currently unavailable. Tap "Launch Web App" to trade now.';
            noticeEl.style.display = 'block';
        }
    }

    function handleInstallPcClick() {
        var noticeEl = shadow.getElementById('lp-download-notice');
        if (deferredInstallPrompt) {
            deferredInstallPrompt.prompt();
            if (deferredInstallPrompt.userChoice && typeof deferredInstallPrompt.userChoice.then === 'function') {
                deferredInstallPrompt.userChoice.then(function () {
                    deferredInstallPrompt = null;
                });
            } else {
                deferredInstallPrompt = null;
            }
        } else {
            noticeEl.textContent = "Click the Install icon (\u2295) in your browser's address bar to install on PC.";
            noticeEl.style.display = 'block';
        }
    }

    var installPcBtn = shadow.getElementById('lp-install-pc-btn');
    window.addEventListener('appinstalled', function () {
        deferredInstallPrompt = null;
        try {
            localStorage.setItem('piptrader_installed', 'true');
            localStorage.setItem('pip_hommie_installed', 'true');
        } catch (_) {}
        if (installPcBtn) installPcBtn.style.display = 'none';
        var noticeEl = shadow.getElementById('lp-download-notice');
        if (noticeEl) noticeEl.style.display = 'none';
        enterTradingApp();
    });

    ['(display-mode: standalone)', '(display-mode: window-controls-overlay)'].forEach(function (query) {
        try {
            var mq = window.matchMedia && window.matchMedia(query);
            if (mq && typeof mq.addEventListener === 'function') {
                mq.addEventListener('change', function (e) {
                    if (e.matches) {
                        try {
                            localStorage.setItem('piptrader_installed', 'true');
                            localStorage.setItem('pip_hommie_installed', 'true');
                        } catch (_) {}
                        enterTradingApp();
                    }
                });
            }
        } catch (_) {}
    });

    shadow.getElementById('lp-download-btn').addEventListener('click', handleDownloadClick);
    if (installPcBtn) installPcBtn.addEventListener('click', handleInstallPcClick);
    shadow.getElementById('lp-open-web-btn').addEventListener('click', enterTradingApp);

    document.body.appendChild(host);
})();
