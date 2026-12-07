package com.example

/**
 * Centralized PipTraderAI configuration sourced from BuildConfig / .env.
 * Defaults to the self-hosted FastAPI MT5 Bridge (http://127.0.0.1:8000).
 */
internal object AppConfig {
    const val ACTIVE_PROVIDER = "mt5Bridge"
    const val DEFAULT_MT5_BRIDGE_URL = "http://127.0.0.1:8000"

    val apkDownloadUrl: String
        get() = BuildConfig.APK_DOWNLOAD_URL.trim()

    val hasCustomApkUrl: Boolean
        get() = apkDownloadUrl.startsWith("https://") && !apkDownloadUrl.startsWith("PASTE_")

    val mt5BridgeUrl: String
        get() {
            val raw = BuildConfig.MT5_BRIDGE_URL.trim().trimEnd('/')
            return if (raw.startsWith("http://") || raw.startsWith("https://")) raw else DEFAULT_MT5_BRIDGE_URL
        }

    val mt5BridgeApiKey: String
        get() {
            val raw = BuildConfig.MT5_BRIDGE_API_KEY.trim()
            return if (raw.isEmpty() || raw.startsWith("PASTE_")) "" else raw
        }

    fun hasConfiguredAccessPassword(): Boolean = false

    fun verifyAccessPassword(candidate: String): Boolean = true

    fun accessPasswordFingerprint(): String = ""
}
