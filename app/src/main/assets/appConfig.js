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

    // 4. Personal password required to unlock the mobile app:
    var APP_ACCESS_PASSWORD = '200@Ayobi';

    // 5. App version used for OTA update checks and GitHub Releases comparison:
    var APP_VERSION = '1.0.0';
    var GITHUB_RELEASES_API_URL = 'https://api.github.com/repos/hommiebrian23-ctrl/Pip_Hommie/releases/latest';

    var PLACEHOLDER_APK = 'https://github.com/hommiebrian23-ctrl/Pip_Hommie/releases/latest/download/Pip_Hommie.apk';
    var PLACEHOLDER_KEY = 'cf_api_2e2a3127c6439eb5e136546adeeae88db735bf8c03a07acc7edf317f171eb0c2';
    var PLACEHOLDER_PASS = '200@Ayobi';

    function isValidHttpUrl(url, placeholder) {
        if (!url || typeof url !== 'string' || url === placeholder) return false;
        try {
            var parsed = new URL(url.trim());
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch (_) {
            return false;
        }
    }

    function constantTimeEqual(a, b) {
        var sa = String(a || '');
        var sb = String(b || '');
        if (sa.length !== sb.length || sa.length === 0) return false;
        var diff = 0;
        for (var i = 0; i < sa.length; i++) {
            diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
        }
        return diff === 0;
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
        var bridge = nativeBridge();
        if (bridge && typeof bridge.getTickerAllApiKey === 'function') {
            var nativeKey = String(bridge.getTickerAllApiKey() || '').trim();
            if (nativeKey && nativeKey !== PLACEHOLDER_KEY && nativeKey.indexOf('PASTE_') !== 0) return nativeKey;
        }
        var localKey = String(TICKERALL_API_KEY || '').trim();
        return (localKey && localKey !== PLACEHOLDER_KEY && localKey.indexOf('PASTE_') !== 0) ? localKey : '';
    }

    function resolveLocalPassword() {
        var p = String(APP_ACCESS_PASSWORD || '').trim();
        return (p && p !== PLACEHOLDER_PASS) ? p : '';
    }

    function hasConfiguredPassword() {
        var bridge = nativeBridge();
        if (bridge && typeof bridge.hasAppAccessPassword === 'function' && bridge.hasAppAccessPassword()) {
            return true;
        }
        return resolveLocalPassword().length > 0;
    }

    function verifyAccessPassword(candidate) {
        var input = String(candidate || '');
        if (!input) return false;
        var bridge = nativeBridge();
        if (bridge && typeof bridge.hasAppAccessPassword === 'function' && bridge.hasAppAccessPassword()) {
            return Boolean(bridge.verifyAppAccessPassword(input));
        }
        var localPw = resolveLocalPassword();
        if (!localPw) return false;
        return constantTimeEqual(localPw, input);
    }

    function getAccessPasswordFingerprint() {
        var bridge = nativeBridge();
        if (bridge && typeof bridge.hasAppAccessPassword === 'function' && bridge.hasAppAccessPassword()) {
            return Promise.resolve(String(bridge.getAppAccessPasswordFingerprint() || ''));
        }
        var localPw = resolveLocalPassword();
        if (!localPw) return Promise.resolve('');
        if (window.crypto && window.crypto.subtle) {
            return window.crypto.subtle
                .digest('SHA-256', new TextEncoder().encode('piptrader_unlock::' + localPw))
                .then(function (buf) {
                    return Array.from(new Uint8Array(buf))
                        .map(function (b) { return b.toString(16).padStart(2, '0'); })
                        .join('')
                        .slice(0, 24);
                });
        }
        return Promise.resolve('fp_' + localPw.length);
    }

    var config = {
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        TICKERALL_BASE_URL: resolveTickerAllBaseUrl(),
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL, PLACEHOLDER_APK);
        },
        getTickerAllBaseUrl: resolveTickerAllBaseUrl,
        getTickerAllApiKey: resolveTickerAllApiKey,
        hasConfiguredTickerAllKey: function () {
            return resolveTickerAllApiKey().length > 0;
        },
        hasConfiguredAccessPassword: hasConfiguredPassword,
        verifyAccessPassword: verifyAccessPassword,
        getAccessPasswordFingerprint: getAccessPasswordFingerprint
    };

    Object.defineProperty(window, 'PipTraderConfig', {
        value: Object.freeze(config),
        writable: false,
        configurable: false
    });
})();
