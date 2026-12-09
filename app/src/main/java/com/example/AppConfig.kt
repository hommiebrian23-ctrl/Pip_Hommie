package com.example

/**
 * Centralized PipTraderAI configuration.
 * Active trading provider: TickerAll API via Cloudflare Worker proxy.
 * Authentication is injected server-side by the Cloudflare Worker.
 */
internal object AppConfig {
    const val ACTIVE_PROVIDER = "tickerAllProxy"
    const val TICKERALL_PROXY_BASE_URL = "https://tickerall-proxy.hommiebrian23.workers.dev"
    const val DEFAULT_TICKERALL_ACCOUNT_ID = "cmxfws57gaq2gtl01nofw8gk3"

    val apkDownloadUrl: String
        get() = BuildConfig.APK_DOWNLOAD_URL.trim()

    val hasCustomApkUrl: Boolean
        get() = apkDownloadUrl.startsWith("https://") && !apkDownloadUrl.startsWith("PASTE_")

    fun hasConfiguredAccessPassword(): Boolean = false

    fun verifyAccessPassword(candidate: String): Boolean = true

    fun accessPasswordFingerprint(): String = ""
}
