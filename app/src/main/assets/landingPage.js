/**
 * ============================================================================
 * PIPTRADER AI — ISOLATED LANDING PAGE WEBSITE WRAPPER (landingPage.js)
 * ============================================================================
 * Wraps the entry point for shared web links using a Shadow DOM overlay so the
 * existing trading app's HTML, CSS, layout, themes, MT5 bridge, and robot
 * engine remain 100% untouched.
 *
 * AUTOMATIC BYPASS:
 * - Installed Android APK (native WebView / __PIPTRADER_NATIVE_APK__)
 * - Trusted Web Activity (document.referrer includes 'android-app://')
 * - Standalone PWA (display-mode: standalone)
 * - Direct URL override (?app=true)
 * ============================================================================
 */
(function initLandingPageWrapper() {
    'use strict';

    function isInstalledAppOrBypass() {
        try {
            var params = new URLSearchParams(window.location.search || '');
            if (params.get('landing') === 'true') return false;
            if (params.get('app') === 'true') return true;
        } catch (_) {}

        if (window.__PIPTRADER_NATIVE_APK__ === true) return true;

        if (
            window.AndroidAiBridge &&
            typeof window.AndroidAiBridge.isNativeApk === 'function' &&
            window.AndroidAiBridge.isNativeApk() === true
        ) {
            return true;
        }

        try {
            if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
                return true;
            }
            if (window.matchMedia && window.matchMedia('(display-mode: window-controls-overlay)').matches) {
                return true;
            }
        } catch (_) {}

        try {
            if (localStorage.getItem('pip_hommie_installed') === 'true') {
                return true;
            }
        } catch (_) {}

        if (window.navigator && window.navigator.standalone === true) return true;

        if (document.referrer && document.referrer.indexOf('android-app://') !== -1) {
            return true;
        }

        var ua = (navigator && navigator.userAgent) || '';
        if (/;\s*wv\)/i.test(ua)) return true;

        return false;
    }

    // Register lightweight PWA Service Worker on web browsers (skip inside native Android APK)
    (function registerPwaServiceWorker() {
        var isNative = Boolean(
            window.__PIPTRADER_NATIVE_APK__ === true ||
            (window.AndroidAiBridge && typeof window.AndroidAiBridge.isNativeApk === 'function' && window.AndroidAiBridge.isNativeApk() === true)
        );
        if (!isNative && 'serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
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

    var host = document.createElement('div');
    host.id = 'pt-landing-wrapper';
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '9999';
    host.style.overflowY = 'auto';
    host.style.background = '#080b12';

    var shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = [
        '<style>',
        '  *, *::before, *::after { box-sizing: border-box; }',
        '  :host { display: block; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #f8fafc; }',
        '  .lp-root {',
        '    min-height: 100vh;',
        '    background:',
        '      radial-gradient(circle at 85% 15%, rgba(255, 23, 68, 0.22) 0%, transparent 45%),',
        '      radial-gradient(circle at 12% 72%, rgba(255, 59, 92, 0.14) 0%, transparent 48%),',
        '      #080b12;',
        '    padding: 20px 16px 56px;',
        '  }',
        '  .lp-shell { max-width: 960px; margin: 0 auto; }',
        '  .lp-nav {',
        '    display: flex; align-items: center; justify-content: space-between; gap: 12px;',
        '    padding: 10px 14px; border-radius: 18px;',
        '    background: rgba(19, 24, 38, 0.90); border: 1px solid rgba(255, 59, 92, 0.28);',
        '    backdrop-filter: blur(14px); margin-bottom: 28px;',
        '  }',
        '  .lp-brand { display: flex; align-items: center; gap: 10px; }',
        '  .lp-logo {',
        '    width: 56px; height: 36px; border-radius: 10px; overflow: hidden;',
        '    background: #050102; border: 1px solid rgba(255, 23, 68, 0.55);',
        '    box-shadow: 0 0 18px rgba(255, 23, 68, 0.42);',
        '    display: flex; align-items: center; justify-content: center; flex-shrink: 0;',
        '  }',
        '  .lp-logo img { width: 100%; height: 100%; object-fit: cover; display: block; }',
        '  .lp-wordmark { display: inline-flex; align-items: baseline; font-style: italic; font-weight: 900; letter-spacing: -0.03em; line-height: 1; }',
        '  .lp-pip { font-size: 18px; color: #ff1744; text-shadow: 0 0 12px rgba(255, 23, 68, 0.5); }',
        '  .lp-trader { font-size: 18px; color: #ffffff; }',
        '  .lp-ai-box { display: inline-flex; flex-direction: column; align-items: flex-end; margin-left: 1px; line-height: 0.9; }',
        '  .lp-ai { font-size: 22px; color: #ff1744; text-shadow: 0 0 14px rgba(255, 23, 68, 0.65); }',
        '  .lp-trails { display: flex; flex-direction: column; align-items: flex-end; gap: 1.5px; width: 26px; margin-top: 1px; }',
        '  .lp-trails span { display: block; height: 1.6px; border-radius: 999px; background: linear-gradient(90deg, rgba(255,23,68,0), #ff1744 65%, #ff5470); }',
        '  .lp-trails span:nth-child(1) { width: 26px; }',
        '  .lp-trails span:nth-child(2) { width: 19px; }',
        '  .lp-trails span:nth-child(3) { width: 12px; }',
        '  .lp-tagline { font-size: 8.5px; font-weight: 800; font-style: italic; letter-spacing: 0.13em; color: #cbd5e1; text-transform: uppercase; margin-top: 3px; }',
        '  .lp-tagline b { color: #ff1744; }',
        '  .lp-hero-art { width: 100%; max-width: 260px; margin: 0 auto 14px; border-radius: 20px; overflow: hidden; border: 1px solid rgba(255,23,68,0.45); box-shadow: 0 0 28px rgba(255,23,68,0.28); background: #050102; }',
        '  .lp-hero-art img { width: 100%; height: auto; display: block; }',
        '  .lp-nav-btn {',
        '    background: rgba(30, 41, 59, 0.9); border: 1px solid #334155; color: #f8fafc;',
        '    font-size: 12px; font-weight: 700; padding: 9px 14px; border-radius: 12px; cursor: pointer;',
        '  }',
        '  .lp-nav-btn:hover { border-color: rgba(255, 59, 92, 0.6); }',
        '  .lp-hero {',
        '    text-align: center; padding: 28px 18px 34px; border-radius: 28px;',
        '    background: rgba(19, 24, 38, 0.92); border: 1px solid rgba(255, 59, 92, 0.30);',
        '    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), 0 0 36px rgba(255, 23, 68, 0.14);',
        '    margin-bottom: 24px;',
        '  }',
        '  .lp-pill {',
        '    display: inline-flex; align-items: center; gap: 7px;',
        '    padding: 5px 12px; border-radius: 999px; font-size: 11px; font-weight: 700;',
        '    background: rgba(255, 23, 68, 0.14); border: 1px solid rgba(255, 59, 92, 0.42);',
        '    color: #ff6b81; margin-bottom: 16px;',
        '  }',
        '  .lp-dot {',
        '    width: 7px; height: 7px; border-radius: 999px; background: #ff1744;',
        '    box-shadow: 0 0 10px rgba(255, 23, 68, 0.9);',
        '  }',
        '  .lp-title {',
        '    font-size: clamp(26px, 5vw, 42px); font-weight: 900; line-height: 1.12;',
        '    letter-spacing: -0.03em; margin: 0 0 12px; color: #ffffff;',
        '  }',
        '  .lp-accent { color: #ff3b5c; text-shadow: 0 0 20px rgba(255, 23, 68, 0.45); }',
        '  .lp-subtitle {',
        '    font-size: 14px; line-height: 1.6; color: #94a3b8; max-width: 600px; margin: 0 auto 24px;',
        '  }',
        '  .lp-cta-row {',
        '    display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 12px;',
        '  }',
        '  .lp-btn-primary {',
        '    display: inline-flex; align-items: center; justify-content: center; gap: 8px;',
        '    padding: 14px 24px; border-radius: 14px; border: none; cursor: pointer;',
        '    background: linear-gradient(90deg, #ff0a3c 0%, #ff2e55 55%, #ff5470 100%);',
        '    box-shadow: 0 6px 26px rgba(255, 23, 68, 0.55);',
        '    color: #ffffff; font-size: 14px; font-weight: 800; min-height: 48px;',
        '  }',
        '  .lp-btn-secondary {',
        '    display: inline-flex; align-items: center; justify-content: center; gap: 8px;',
        '    padding: 14px 22px; border-radius: 14px; cursor: pointer;',
        '    background: rgba(13, 17, 27, 0.95); border: 1px solid #334155;',
        '    color: #f8fafc; font-size: 14px; font-weight: 700; min-height: 48px;',
        '  }',
        '  .lp-btn-secondary:hover { border-color: rgba(255, 59, 92, 0.6); }',
        '  .lp-notice {',
        '    margin: 14px auto 0; max-width: 520px; font-size: 12px; color: #fbbf24;',
        '    background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.35);',
        '    border-radius: 12px; padding: 9px 12px; display: none;',
        '  }',
        '  .lp-section-title {',
        '    font-size: 18px; font-weight: 800; margin: 24px 0 12px; letter-spacing: -0.02em;',
        '  }',
        '  .lp-grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; }',
        '  .lp-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }',
        '  .lp-card {',
        '    background: rgba(19, 24, 38, 0.94); border: 1px solid rgba(30, 41, 59, 0.95);',
        '    border-radius: 20px; padding: 18px;',
        '  }',
        '  .lp-card-title { font-size: 14px; font-weight: 800; margin: 0 0 6px; color: #ffffff; }',
        '  .lp-card-body { font-size: 12.5px; line-height: 1.55; color: #94a3b8; margin: 0; }',
        '  .lp-step-num {',
        '    display: inline-flex; align-items: center; justify-content: center;',
        '    width: 28px; height: 28px; border-radius: 9px; margin-bottom: 10px;',
        '    background: rgba(255, 23, 68, 0.16); border: 1px solid rgba(255, 59, 92, 0.42);',
        '    color: #ff4d6d; font-size: 12px; font-weight: 800;',
        '  }',
        '  .lp-footer {',
        '    margin-top: 26px; text-align: center; font-size: 11px; color: #64748b;',
        '  }',
        '</style>',
        '<div class="lp-root">',
        '  <div class="lp-shell">',
        '    <header class="lp-nav">',
        '      <div class="lp-brand">',
        '        <div class="lp-logo">',
        '          <img src="./icons/brand-bull-mark.png" alt="PipTraderAI Red Charging Bull">',
        '        </div>',
        '        <div>',
        '          <div class="lp-wordmark"><span class="lp-pip">Pip</span><span class="lp-trader">Trader</span><span class="lp-ai-box"><span class="lp-ai">AI</span><span class="lp-trails"><span></span><span></span><span></span></span></span></div>',
        '          <div class="lp-tagline">TRADE SMARTER <b>&bull;</b> PROFIT HIGHER</div>',
        '        </div>',
        '      </div>',
        '      <button type="button" id="lp-nav-open" class="lp-nav-btn">Open Web App</button>',
        '    </header>',
        '    <section class="lp-hero">',
        '      <div class="lp-hero-art"><img src="./icons/brand-hero.png" alt="PipTraderAI — Trade Smarter Profit Higher"></div>',
        '      <div class="lp-pill"><span class="lp-dot"></span><span>MT5 Automated Trading Robot • Mobile &amp; PC Ready</span></div>',
        '      <h1 class="lp-title">Automated <span class="lp-accent">MT5 Scalping</span> Built for Speed</h1>',
        '      <p class="lp-subtitle">Connect your MetaTrader 5 Demo or Live broker account, configure lot size and risk limits, and let PipTraderAI scan price action and execute scalping setups automatically.</p>',
        '      <div class="lp-cta-row">',
        '        <button type="button" id="lp-download-btn" class="lp-btn-primary">',
        '          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" x2="12" y1="15" y2="3"></line></svg>',
        '          <span>Download Mobile App (APK)</span>',
        '        </button>',
        '        <button type="button" id="lp-install-pc-btn" class="lp-btn-secondary" style="border-color:rgba(255,59,92,0.5);color:#ff6b81;">',
        '          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>',
        '          <span>Install PC App (Windows / Desktop)</span>',
        '        </button>',
        '        <button type="button" id="lp-open-web-btn" class="lp-btn-secondary">',
        '          <span>Open Web App</span>',
        '        </button>',
        '      </div>',
        '      <div id="lp-download-notice" class="lp-notice"></div>',
        '    </section>',
        '    <h2 class="lp-section-title">How the Robot Works</h2>',
        '    <div class="lp-grid-3">',
        '      <div class="lp-card">',
        '        <h3 class="lp-card-title">1. Continuous Market Scanning</h3>',
        '        <p class="lp-card-body">Monitors XAUUSD, Forex majors, indices, and synthetics in real time to identify high-probability M1/M5 momentum entries.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <h3 class="lp-card-title">2. Automated MT5 Execution</h3>',
        '        <p class="lp-card-body">Dispatches BUY and SELL orders directly through your selected MetaTrader 5 broker server with instant ticket logging.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <h3 class="lp-card-title">3. Built-In Trailing SL &amp; Trade Log</h3>',
        '        <p class="lp-card-body">Manages every active ticket with Take Profit, Stop Loss, Trailing SL, live execution journal, and full Trade History tracking.</p>',
        '      </div>',
        '    </div>',
        '    <h2 class="lp-section-title">Get Started in 4 Steps</h2>',
        '    <div class="lp-grid-2">',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">01</div>',
        '        <h3 class="lp-card-title">Download the Mobile App (APK)</h3>',
        '        <p class="lp-card-body">Tap the Download Mobile App button above to download the Android APK package directly to your phone.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">02</div>',
        '        <h3 class="lp-card-title">Install and Open on Your Phone</h3>',
        '        <p class="lp-card-body">Open the downloaded APK file (enable "Install from Unknown Sources" if prompted by Android) and launch PipTraderAI.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">03</div>',
        '        <h3 class="lp-card-title">Connect Your MT5 Account</h3>',
        '        <p class="lp-card-body">Choose your broker server, select Demo or Live, and sign in with your MT5 Login ID and trader password.</p>',
        '      </div>',
        '      <div class="lp-card">',
        '        <div class="lp-step-num">04</div>',
        '        <h3 class="lp-card-title">Activate the Robot &amp; Trade</h3>',
        '        <p class="lp-card-body">Set your preferred symbol and lot size, toggle the Auto-Scalping Robot ON, and monitor live tickets and trade history.</p>',
        '      </div>',
        '    </div>',
        '    <p class="lp-footer">Trading leveraged markets involves risk. Always verify broker settings on a Demo account first.</p>',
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
                'Mobile app download is currently unavailable. Tap "Open Web App" to trade now.';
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
        try { localStorage.setItem('pip_hommie_installed', 'true'); } catch (_) {}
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
                        try { localStorage.setItem('pip_hommie_installed', 'true'); } catch (_) {}
                        enterTradingApp();
                    }
                });
            }
        } catch (_) {}
    });

    shadow.getElementById('lp-download-btn').addEventListener('click', handleDownloadClick);
    if (installPcBtn) installPcBtn.addEventListener('click', handleInstallPcClick);
    shadow.getElementById('lp-open-web-btn').addEventListener('click', enterTradingApp);
    shadow.getElementById('lp-nav-open').addEventListener('click', enterTradingApp);

    document.body.appendChild(host);
})();
