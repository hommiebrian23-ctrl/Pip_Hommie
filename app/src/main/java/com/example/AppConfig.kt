package com.example

/**
 * Centralized developer configuration sourced from BuildConfig / AI Studio Secrets (.env).
 * Keeps APK_DOWNLOAD_URL and future backend middleware settings isolated from end-user UI.
 */
internal object AppConfig {
    private const val PLACEHOLDER_APK = "PASTE_YOUR_APK_DOWNLOAD_LINK_HERE"

    val apkDownloadUrl: String
        get() = BuildConfig.APK_DOWNLOAD_URL.trim()

    val hasCustomApkUrl: Boolean
        get() = apkDownloadUrl.startsWith("https://") && apkDownloadUrl != PLACEHOLDER_APK
}
