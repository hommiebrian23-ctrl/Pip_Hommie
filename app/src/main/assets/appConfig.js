/**
 * ============================================================================
 * PIPTRADER AI — CENTRAL CONFIGURATION (appConfig.js)
 * ============================================================================
 * Active trading data & execution provider: self-hosted FastAPI MT5 Bridge
 * (`HOMMIE_LOCAL_TRADING_API` / `mt5Bridge`).
 * Default BRIDGE_URL points to the Cloudflare Tunnel endpoint and sanitizes
 * all whitespace and trailing slashes on both load and save.
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    var BRAND_NAME = 'PipTraderAI';
    var ACTIVE_PROVIDER = 'mt5Bridge';
    var BRIDGE_URL = 'https://realtors-gary-renew-lens.trycloudflare.com';
    var STORAGE_BRIDGE_URL_KEY = 'piptrader_mt5_bridge_url';
    var STORAGE_BRIDGE_API_KEY = 'piptrader_mt5_bridge_api_key';
    var STORAGE_BRIDGE_MIGRATED_KEY = 'piptrader_mt5_bridge_url_migrated_v2';

    // GitHub Releases APK download link (preserved):
    var APK_DOWNLOAD_URL = 'https://github.com/hommiebrian23-ctrl/Pip_Hommie/releases/latest/download/Pip_Hommie.apk';

    // App version used for OTA update checks and GitHub Releases comparison:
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

    function isLocalHostString(hostPart) {
        var h = String(hostPart || '').toLowerCase();
        return h.indexOf('127.0.0.1') === 0 ||
            h.indexOf('localhost') === 0 ||
            h.indexOf('192.168.') === 0 ||
            h.indexOf('10.') === 0 ||
            /^172\.(1[6-9]|2\d|3[0-1])\./.test(h);
    }

    function sanitizeBridgeUrl(rawUrl) {
        var cleaned = String(rawUrl || '').trim();
        if (!cleaned || cleaned.indexOf('PASTE_') === 0) {
            return BRIDGE_URL;
        }
        // Strip accidental query strings, hash fragments, or trailing /docs from Swagger links
        cleaned = cleaned.replace(/[?#].*$/, '').trim();
        cleaned = cleaned.replace(/\/docs\/?$/i, '').replace(/\/+$/, '');
        if (!cleaned) {
            return BRIDGE_URL;
        }
        if (!/^https?:\/\//i.test(cleaned)) {
            cleaned = (isLocalHostString(cleaned) ? 'http://' : 'https://') + cleaned;
        }
        cleaned = cleaned.replace(/\/+$/, '');
        return isValidHttpUrl(cleaned) ? cleaned : BRIDGE_URL;
    }

    function nativeBridge() {
        return window.AndroidAiBridge || null;
    }

    // One-time migration off legacy localhost default so existing installs pick up Cloudflare Tunnel
    (function migrateLegacyLocalhostDefault() {
        try {
            if (localStorage.getItem(STORAGE_BRIDGE_MIGRATED_KEY) === '1') return;
            var saved = localStorage.getItem(STORAGE_BRIDGE_URL_KEY);
            if (saved) {
                var norm = sanitizeBridgeUrl(saved).toLowerCase();
                if (norm === 'http://127.0.0.1:8000' || norm === 'http://localhost:8000') {
                    localStorage.setItem(STORAGE_BRIDGE_URL_KEY, BRIDGE_URL);
                } else {
                    localStorage.setItem(STORAGE_BRIDGE_URL_KEY, sanitizeBridgeUrl(saved));
                }
            }
            localStorage.setItem(STORAGE_BRIDGE_MIGRATED_KEY, '1');
        } catch (_) {}
    })();

    function getMt5BridgeUrl() {
        try {
            var saved = localStorage.getItem(STORAGE_BRIDGE_URL_KEY);
            if (saved && String(saved).trim() !== '') {
                var sanitizedSaved = sanitizeBridgeUrl(saved);
                if (sanitizedSaved !== saved) {
                    localStorage.setItem(STORAGE_BRIDGE_URL_KEY, sanitizedSaved);
                }
                return sanitizedSaved;
            }
        } catch (_) {}

        var bridge = nativeBridge();
        if (bridge && typeof bridge.getMt5BridgeUrl === 'function') {
            var nativeUrl = String(bridge.getMt5BridgeUrl() || '').trim();
            if (nativeUrl && isValidHttpUrl(nativeUrl)) {
                return sanitizeBridgeUrl(nativeUrl);
            }
        }

        return BRIDGE_URL;
    }

    function setMt5BridgeUrl(url) {
        var sanitized = sanitizeBridgeUrl(url);
        try {
            localStorage.setItem(STORAGE_BRIDGE_URL_KEY, sanitized);
            localStorage.setItem(STORAGE_BRIDGE_MIGRATED_KEY, '1');
        } catch (_) {}
        return sanitized;
    }

    function getMt5BridgeApiKey() {
        try {
            var saved = localStorage.getItem(STORAGE_BRIDGE_API_KEY);
            if (saved != null && String(saved).trim() !== '') {
                var trimmedSaved = String(saved).trim();
                if (trimmedSaved !== saved) {
                    localStorage.setItem(STORAGE_BRIDGE_API_KEY, trimmedSaved);
                }
                return trimmedSaved;
            }
        } catch (_) {}

        var bridge = nativeBridge();
        if (bridge && typeof bridge.getMt5BridgeApiKey === 'function') {
            var nativeKey = String(bridge.getMt5BridgeApiKey() || '').trim();
            if (nativeKey && nativeKey.indexOf('PASTE_') !== 0) {
                return nativeKey;
            }
        }
        return '';
    }

    function getMt5BridgeApiKeySource() {
        try {
            var saved = localStorage.getItem(STORAGE_BRIDGE_API_KEY);
            if (saved != null && String(saved).trim() !== '') return 'localStorage';
        } catch (_) {}
        var bridge = nativeBridge();
        if (bridge && typeof bridge.getMt5BridgeApiKey === 'function') {
            var nativeKey = String(bridge.getMt5BridgeApiKey() || '').trim();
            if (nativeKey && nativeKey.indexOf('PASTE_') !== 0) return 'appConfig';
        }
        return 'none';
    }

    function setMt5BridgeApiKey(key) {
        var trimmed = String(key || '').trim();
        try {
            if (trimmed) {
                localStorage.setItem(STORAGE_BRIDGE_API_KEY, trimmed);
            } else {
                localStorage.removeItem(STORAGE_BRIDGE_API_KEY);
            }
        } catch (_) {}
        return trimmed;
    }

    var config = {
        BRAND_NAME: BRAND_NAME,
        activeProvider: ACTIVE_PROVIDER,
        BRIDGE_URL: BRIDGE_URL,
        MT5_BRIDGE_DEFAULT_URL: BRIDGE_URL,
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL);
        },
        sanitizeBridgeUrl: sanitizeBridgeUrl,
        getMt5BridgeUrl: getMt5BridgeUrl,
        setMt5BridgeUrl: setMt5BridgeUrl,
        getMt5BridgeApiKey: getMt5BridgeApiKey,
        setMt5BridgeApiKey: setMt5BridgeApiKey,
        getMt5BridgeApiKeySource: getMt5BridgeApiKeySource,
        getHommieApiKey: getMt5BridgeApiKey,
        setHommieApiKey: setMt5BridgeApiKey,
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
