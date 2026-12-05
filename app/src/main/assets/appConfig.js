/**
 * ============================================================================
 * PIPTRADER AI — CENTRALIZED CONFIGURATION (appConfig.js)
 * ============================================================================
 * 1. APK_DOWNLOAD_URL:
 *    The ONLY active setting you need to edit in Google AI Studio before
 *    pushing to GitHub for the web landing page download button.
 *
 * 2. API_CONFIG_MODE ('frontend_user' | 'backend_middleware'):
 *    - 'frontend_user' (default): Users unlock the password-protected in-app
 *      API Manager with their own password and connect their personal broker
 *      API (Deriv, Capital.com, OANDA, or Custom Multi-Broker MT5 Bridge).
 *    - 'backend_middleware': Future mode. Flipping this switch automatically
 *      hides all frontend API fields and routes every user through
 *      BACKEND_MIDDLEWARE_CONFIG without changing the trading engine.
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    // Active setting for the Web Landing Page "Download Mobile App" button:
    var APK_DOWNLOAD_URL = 'PASTE_YOUR_APK_DOWNLOAD_LINK_HERE';

    // Future-ready broker API routing switch:
    // Allowed values: 'frontend_user' | 'backend_middleware'
    var API_CONFIG_MODE = 'frontend_user';

    // Unused while API_CONFIG_MODE === 'frontend_user'.
    // Populate these when switching to a single multi-broker middleware API.
    var BACKEND_MIDDLEWARE_CONFIG = {
        url: 'PASTE_MIDDLEWARE_URL_HERE',
        apiKey: 'PASTE_MIDDLEWARE_API_KEY_HERE'
    };

    var PLACEHOLDER_APK = 'PASTE_YOUR_APK_DOWNLOAD_LINK_HERE';
    var PLACEHOLDER_MW_URL = 'PASTE_MIDDLEWARE_URL_HERE';
    var PLACEHOLDER_MW_KEY = 'PASTE_MIDDLEWARE_API_KEY_HERE';

    function isValidHttpUrl(url, placeholder) {
        if (!url || typeof url !== 'string' || url === placeholder) return false;
        try {
            var parsed = new URL(url.trim());
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch (_) {
            return false;
        }
    }

    var config = {
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        API_CONFIG_MODE: API_CONFIG_MODE === 'backend_middleware' ? 'backend_middleware' : 'frontend_user',
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL, PLACEHOLDER_APK);
        },
        isBackendMiddlewareMode: function () {
            return this.API_CONFIG_MODE === 'backend_middleware';
        },
        getBackendMiddlewareConfig: function () {
            var url = String(BACKEND_MIDDLEWARE_CONFIG.url || '').trim();
            var key = String(BACKEND_MIDDLEWARE_CONFIG.apiKey || '').trim();
            return {
                url: url !== PLACEHOLDER_MW_URL ? url : '',
                apiKey: key !== PLACEHOLDER_MW_KEY ? key : ''
            };
        }
    };

    Object.defineProperty(window, 'PipTraderConfig', {
        value: Object.freeze(config),
        writable: false,
        configurable: false
    });
})();
