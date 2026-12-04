package com.example

import android.annotation.SuppressLint
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.lifecycleScope
import com.example.ui.theme.PipTraderTheme
import com.example.ui.theme.VoidNavy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val WEB_TAG = "PipTraderWebHost"
private val LightCanvas = ComposeColor(0xFFF4F6FB)

class MainActivity : ComponentActivity() {

    private val aiRepository = AiBridgeRepository()
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var webViewRef: WebView? = null
    private var isLightTheme by mutableStateOf(false)

    private val photoPickerLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        callback?.onReceiveValue(if (uri != null) arrayOf(uri) else emptyArray())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // STEP 1: Configure Firebase App Check with launch intent before UI or AI calls.
        configureAppCheck(this, intent)

        // STEP 2: Full-bleed dark edge-to-edge system bars by default.
        applySystemBars(light = false)

        val bundledHtml = assets.open("index.html").bufferedReader().use { it.readText() }

        setContent {
            PipTraderTheme {
                PipTraderWebHostScreen(
                    htmlContent = bundledHtml,
                    isLightTheme = isLightTheme,
                    onWebViewReady = { webViewRef = it },
                    onShowPhotoPicker = { callback ->
                        pendingFileCallback?.onReceiveValue(null)
                        pendingFileCallback = callback
                        photoPickerLauncher.launch(
                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                        )
                    },
                    jsBridge = remember { AndroidAiJsBridge() },
                    onBackPress = { handleBackNavigation() }
                )
            }
        }
    }

    private fun applySystemBars(light: Boolean) {
        if (light) {
            enableEdgeToEdge(
                statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
                navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
            )
        } else {
            enableEdgeToEdge(
                statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
                navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
            )
        }
    }

    private fun handleBackNavigation() {
        val webView = webViewRef
        if (webView == null) {
            finish()
            return
        }
        webView.evaluateJavascript("window.handleAndroidBack ? window.handleAndroidBack() : 'exit'") { result ->
            if (result != "\"handled\"") {
                finish()
            }
        }
    }

    private fun dispatchAiResultToJs(requestId: String, ok: Boolean, payload: String) {
        val safeId = JSONObject.quote(requestId)
        val safePayload = JSONObject.quote(payload)
        runOnUiThread {
            webViewRef?.evaluateJavascript(
                "window.__onAndroidAiResult($safeId, $ok, $safePayload);",
                null
            )
        }
    }

    inner class AndroidAiJsBridge {
        @JavascriptInterface
        fun setThemeMode(light: Boolean) {
            runOnUiThread {
                isLightTheme = light
                applySystemBars(light)
                webViewRef?.setBackgroundColor(
                    Color.parseColor(if (light) "#F4F6FB" else "#0A0D14")
                )
            }
        }

        @JavascriptInterface
        fun requestChartAnalysis(requestId: String, pair: String, timeframe: String, imageBase64: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val text = aiRepository.analyzeChart(pair, timeframe, imageBase64)
                    dispatchAiResultToJs(requestId, true, text)
                } catch (e: TimeoutCancellationException) {
                    Log.e(WEB_TAG, "Chart analysis timed out", e)
                    dispatchAiResultToJs(requestId, false, "Analysis timed out. Please try again.")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.e(WEB_TAG, "Chart analysis failed", e)
                    dispatchAiResultToJs(requestId, false, e.localizedMessage ?: "AI analysis error.")
                }
            }
        }

        @JavascriptInterface
        fun requestCopilotChat(requestId: String, message: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val text = aiRepository.sendCopilotMessage(message)
                    dispatchAiResultToJs(requestId, true, text)
                } catch (e: TimeoutCancellationException) {
                    Log.e(WEB_TAG, "Copilot chat timed out", e)
                    dispatchAiResultToJs(requestId, false, "Copilot timed out. Please try again.")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.e(WEB_TAG, "Copilot chat failed", e)
                    dispatchAiResultToJs(requestId, false, e.localizedMessage ?: "Error connecting to assistant.")
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        webViewRef?.onResume()
    }

    override fun onPause() {
        webViewRef?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        webViewRef?.destroy()
        webViewRef = null
        super.onDestroy()
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun PipTraderWebHostScreen(
    htmlContent: String,
    isLightTheme: Boolean,
    onWebViewReady: (WebView) -> Unit,
    onShowPhotoPicker: (ValueCallback<Array<Uri>>) -> Unit,
    jsBridge: MainActivity.AndroidAiJsBridge,
    onBackPress: () -> Unit
) {
    val context = LocalContext.current

    BackHandler(enabled = true) {
        onBackPress()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (isLightTheme) LightCanvas else VoidNavy)
            .systemBarsPadding()
            .imePadding()
    ) {
        val webView = remember {
            WebView(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(Color.parseColor("#0A0D14"))
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    allowFileAccess = false
                    allowContentAccess = true
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    useWideViewPort = true
                    loadWithOverviewMode = true
                }
                addJavascriptInterface(jsBridge, "AndroidAiBridge")
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): Boolean {
                        return request?.url?.host != "piptrader.local"
                    }
                }
                webChromeClient = object : WebChromeClient() {
                    override fun onShowFileChooser(
                        webView: WebView?,
                        filePathCallback: ValueCallback<Array<Uri>>?,
                        fileChooserParams: FileChooserParams?
                    ): Boolean {
                        if (filePathCallback == null) return false
                        onShowPhotoPicker(filePathCallback)
                        return true
                    }
                }
                loadDataWithBaseURL(
                    "https://piptrader.local/",
                    htmlContent,
                    "text/html",
                    "UTF-8",
                    null
                )
            }
        }

        DisposableEffect(webView) {
            onWebViewReady(webView)
            onDispose { }
        }

        AndroidView(
            factory = { webView },
            modifier = Modifier.fillMaxSize()
        )
    }
}
