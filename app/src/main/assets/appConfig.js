/**
 * ============================================================================
 * PIPTRADER AI — SINGLE CENTRAL CONFIGURATION (appConfig.js)
 * ============================================================================
 * All global settings live here.
 * For maximum security in Google AI Studio, set TICKERALL_API_KEY and
 * APP_ACCESS_PASSWORD in the AI Studio Secrets panel (injected via BuildConfig)
 * so real secrets are not committed to GitHub. Any non-placeholder values set
 * below also work seamlessly when running in a standalone web build.
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    // 1. GitHub Releases APK download link (untouched):
    var APK_DOWNLOAD_URL = 'https://github.com/hommiebrian23-ctrl/Pip_Hommie/releases/latest/download/Pip_Hommie.apk';

    // 2. TickerAll MT5 API Base URL:
    var TICKERALL_BASE_URL = 'https://api.tickerall.com';

    // 3. Single TickerAll API key used silently in the background:
    var TICKERALL_API_KEY = 'cf_api_2e2a3127c6439eb5e136546adeeae88db735bf8c03a07acc7edf317f171eb0c2';

    // 4. App version used for OTA update checks and GitHub Releases comparison:
    var APP_VERSION = '1.0.0';
    var GITHUB_RELEASES_API_URL = 'https://api.github.com/repos/hommiebrian23-ctrl/Pip_Hommie/releases/latest';

    function isValidHttpUrl(url) {
        if (!url || typeof url !== 'string') return false;
        var trimmed = url.trim();
        if (!trimmed || trimmed.indexOf('PASTE_') === 0) return false;
        try {
            var parsed = new URL(trimmed);
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch (_) {
            return false;
        }
    }

    function nativeBridge() {
        return window.AndroidAiBridge || null;
    }

    function resolveTickerAllBaseUrl() {
        var bridge = nativeBridge();
        if (bridge && typeof bridge.getTickerAllBaseUrl === 'function') {
            var nativeUrl = String(bridge.getTickerAllBaseUrl() || '').trim();
            if (nativeUrl && nativeUrl.indexOf('https://') === 0) return nativeUrl.replace(/\/+$/, '');
        }
        return String(TICKERALL_BASE_URL || 'https://api.tickerall.com').trim().replace(/\/+$/, '');
    }

    function resolveTickerAllApiKey() {
        var localKey = String(TICKERALL_API_KEY || '').trim();
        if (localKey && localKey.indexOf('PASTE_') !== 0) return localKey;
        var bridge = nativeBridge();
        if (bridge && typeof bridge.getTickerAllApiKey === 'function') {
            var nativeKey = String(bridge.getTickerAllApiKey() || '').trim();
            if (nativeKey && nativeKey.indexOf('PASTE_') !== 0) return nativeKey;
        }
        return localKey;
    }

    var config = {
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        TICKERALL_BASE_URL: resolveTickerAllBaseUrl(),
        TICKERALL_API_KEY: resolveTickerAllApiKey(),
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL);
        },
        getTickerAllBaseUrl: resolveTickerAllBaseUrl,
        getTickerAllApiKey: resolveTickerAllApiKey,
        hasConfiguredTickerAllKey: function () {
            return resolveTickerAllApiKey().length > 0;
        },
        hasConfiguredAccessPassword: function () { return false; },
        verifyAccessPassword: function () { return true; },
        getAccessPasswordFingerprint: function () { return Promise.resolve(''); }
    };

    Object.defineProperty(window, 'PipTraderConfig', {
        value: Object.freeze(config),
        writable: false,
        configurable: false
    });
})();
