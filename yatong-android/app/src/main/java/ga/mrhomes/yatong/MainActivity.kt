package ga.mrhomes.yatong

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    companion object {
        const val ACTION_PROCESS_RECORDING = "ga.mrhomes.yatong.PROCESS_RECORDING"
        const val EXTRA_AUDIO_URI = "audio_uri"
        const val EXTRA_AUDIO_NAME = "audio_name"
        const val EXTRA_CALL_PHONE = "call_phone"
        const val EXTRA_CALL_TYPE = "call_type"
        const val EXTRA_CALL_NAME = "call_name"
        const val APP_URL = "https://land3lab.github.io/mrhomesga/yatong/"
        private const val MAX_FILE_BYTES = 19L * 1024 * 1024
        private const val JS_CHUNK_CHARS = 256 * 1024
    }

    private lateinit var webView: WebView
    private var pageLoaded = false
    private var pendingAudio: Pair<Uri, String>? = null // (uri, 파일명) — 페이지 로드 후 주입
    private var pendingCall: CallInfo? = null // 방금 통화의 상대 번호/이름 — 녹음과 함께 주입
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var lastHandledUri: String? = null // 전체화면+직접실행 동시 진입 시 같은 녹음 중복 처리 방지
    private var lastHandledAt: Long = 0

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val uri = result.data?.data
            fileChooserCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else arrayOf())
            fileChooserCallback = null
        }

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { }

    // "말로 입력하기": 웹 화면이 마이크를 요청하면 안드로이드 권한을 확인한 뒤 허용한다
    private var pendingMicRequest: PermissionRequest? = null
    private val micPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val req = pendingMicRequest
            pendingMicRequest = null
            if (req != null) {
                try {
                    if (granted) req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else req.deny()
                } catch (_: Exception) {
                }
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this)
        setContentView(webView)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true // 주문 기록·API 키 저장(localStorage)에 필요
            mediaPlaybackRequiresUserGesture = true
            allowFileAccess = false
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                pageLoaded = true
                // 웹 화면에 "자동 감지 켜짐" 표시를 위해 네이티브 실행 상태를 알린다
                webView.evaluateJavascript(
                    "window.__nativeMonitoring && window.__nativeMonitoring(true)", null
                )
                flushPendingAudio()
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
            ): Boolean {
                val url = request?.url ?: return false
                // 앱 화면(github.io) 밖으로 나가는 링크(API 키 발급 등)는 브라우저로
                return if (url.host != Uri.parse(APP_URL).host) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                    } catch (_: Exception) {
                    }
                    true
                } else false
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                request ?: return
                val wantsMic = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                // 우리 앱 화면(github.io)이 마이크를 요청할 때만 허용한다
                if (!wantsMic || request.origin?.host != Uri.parse(APP_URL).host) {
                    request.deny()
                    return
                }
                runOnUiThread {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED
                    ) {
                        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                    } else {
                        pendingMicRequest?.deny()
                        pendingMicRequest = request
                        micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    }
                }
            }

            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?,
            ): Boolean {
                fileChooserCallback?.onReceiveValue(arrayOf())
                fileChooserCallback = callback
                val pick = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "audio/*"
                }
                fileChooserLauncher.launch(Intent.createChooser(pick, "녹음 파일 선택"))
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        requestNeededPermissions()
        MonitorService.start(this) // "야통이 실행 중" 지속 알림 + 프로세스 유지 시작
        webView.loadUrl(APP_URL)
        handleIntent(intent)
        UpdateChecker.checkInBackground(this) // 새 버전이 있으면 앱이 스스로 알리고 한 번에 설치
        // 정리는 백그라운드(MonitorService)에서 처리하므로 '다른 앱 위에 표시' 권한 안내는 더 띄우지 않는다
    }

    override fun onResume() {
        super.onResume()
        UpdateChecker.resumePendingInstall(this) // 설치 허용 켜고 돌아오면 업데이트 설치를 이어서 진행
    }

    /** 화면이 켜져 있어도 통화 종료 후 앱이 스스로 뜨려면 '다른 앱 위에 표시'(오버레이) 권한이 필요하다. */
    private fun promptOverlayIfNeeded() {
        if (Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this)) return
        val prefs = getSharedPreferences("yatong", MODE_PRIVATE)
        if (prefs.getBoolean("overlay_dismissed", false)) return
        AlertDialog.Builder(this)
            .setTitle("통화 끝나면 자동으로 열기")
            .setMessage(
                "통화가 끝나면 야통이가 스스로 열려 바로 정리·저장하려면 " +
                    "'다른 앱 위에 표시' 권한이 필요합니다.\n\n" +
                    "[설정 열기]를 누른 뒤 야통이를 켜 주세요.",
            )
            .setPositiveButton("설정 열기") { _, _ ->
                try {
                    startActivity(
                        Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:$packageName"),
                        ),
                    )
                } catch (_: Exception) {
                    try { startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)) } catch (_: Exception) {}
                }
            }
            .setNegativeButton("나중에", null)
            .setNeutralButton("다시 안 보기") { _, _ ->
                prefs.edit().putBoolean("overlay_dismissed", true).apply()
            }
            .show()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun requestNeededPermissions() {
        val wanted = mutableListOf(
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.READ_CALL_LOG,
        )
        if (Build.VERSION.SDK_INT >= 33) {
            wanted += Manifest.permission.READ_MEDIA_AUDIO
            wanted += Manifest.permission.POST_NOTIFICATIONS
        } else {
            wanted += Manifest.permission.READ_EXTERNAL_STORAGE
        }
        val missing = wanted.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) permissionLauncher.launch(missing.toTypedArray())
    }

    private fun handleIntent(intent: Intent?) {
        intent ?: return
        when {
            // 통화 종료 알림에서 진입
            intent.action == ACTION_PROCESS_RECORDING -> {
                val uriStr = intent.getStringExtra(EXTRA_AUDIO_URI) ?: return
                val nowMs = System.currentTimeMillis()
                // 전체화면 인텐트와 직접 실행이 동시에 들어와도 같은 녹음을 한 번만 처리한다
                if (uriStr == lastHandledUri && nowMs - lastHandledAt < 15000) return
                lastHandledUri = uriStr; lastHandledAt = nowMs
                val name = intent.getStringExtra(EXTRA_AUDIO_NAME) ?: "통화녹음.m4a"
                pendingAudio = Uri.parse(uriStr) to name
                val phone = intent.getStringExtra(EXTRA_CALL_PHONE) ?: ""
                pendingCall = if (phone.isNotBlank()) {
                    CallInfo(
                        phone,
                        intent.getStringExtra(EXTRA_CALL_TYPE) ?: "",
                        intent.getStringExtra(EXTRA_CALL_NAME) ?: "",
                    )
                } else null
                flushPendingAudio()
            }
            // 공유 시트에서 진입
            intent.action == Intent.ACTION_SEND -> {
                @Suppress("DEPRECATION")
                val uri: Uri? = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (uri != null) {
                    val fname = queryDisplayName(uri) ?: "통화녹음.m4a"
                    pendingAudio = uri to fname
                    // 공유받은 녹음도 통화기록에서 상대 번호를 찾아 채운다
                    // (파일명 시각 → 그 무렵 통화 매칭. 실패 시 웹의 파일명 파서가 보완)
                    pendingCall = findCallByRecording(fname, uri)
                    flushPendingAudio()
                }
            }
        }
    }

    /** 녹음 파일의 시각(파일명 타임스탬프 또는 파일 수정시각)에 가장 가까운 통화기록을 찾는다. */
    private fun findCallByRecording(fname: String, uri: Uri): CallInfo? {
        val ts = parseTimestamp(fname) ?: fileModifiedTime(uri) ?: return null
        try {
            contentResolver.query(
                android.provider.CallLog.Calls.CONTENT_URI,
                arrayOf(
                    android.provider.CallLog.Calls.NUMBER,
                    android.provider.CallLog.Calls.TYPE,
                    android.provider.CallLog.Calls.CACHED_NAME,
                    android.provider.CallLog.Calls.DATE,
                    android.provider.CallLog.Calls.DURATION,
                ),
                "${android.provider.CallLog.Calls.DATE} BETWEEN ? AND ?",
                arrayOf((ts - 6 * 60 * 60 * 1000).toString(), (ts + 5 * 60 * 1000).toString()),
                "${android.provider.CallLog.Calls.DATE} DESC",
            )?.use { c ->
                var best: CallInfo? = null
                var bestDiff = Long.MAX_VALUE
                while (c.moveToNext()) {
                    val date = c.getLong(3)
                    val dur = c.getLong(4) * 1000 // 통화 시간(ms)
                    // 통화 시작~(종료+5분) 사이에 녹음 시각이 들어오면 그 통화로 본다
                    val diff = when {
                        ts in date..(date + dur + 5 * 60 * 1000) -> 0
                        else -> kotlin.math.abs(ts - date)
                    }
                    if (diff < bestDiff) {
                        bestDiff = diff
                        val type = when (c.getInt(1)) {
                            android.provider.CallLog.Calls.INCOMING_TYPE -> "수신"
                            android.provider.CallLog.Calls.OUTGOING_TYPE -> "발신"
                            else -> ""
                        }
                        best = CallInfo(c.getString(0) ?: "", type, c.getString(2) ?: "")
                    }
                    if (bestDiff == 0L) break
                }
                if (best != null && best.number.isNotBlank() && bestDiff <= 30 * 60 * 1000) return best
            }
        } catch (_: SecurityException) {
        }
        return null
    }

    /** "…251015_143022…" / "…2025-10-15 14-30-22…" 형태의 파일명에서 시각(ms)을 뽑는다. */
    private fun parseTimestamp(name: String): Long? {
        val patterns = listOf(
            Regex("(20\\d{2})[-_.]?(\\d{2})[-_.]?(\\d{2})[ _T]?(\\d{2})[-_.:]?(\\d{2})[-_.:]?(\\d{2})"),
            Regex("(\\d{2})(\\d{2})(\\d{2})[_ ](\\d{2})(\\d{2})(\\d{2})"),
        )
        for (re in patterns) {
            val m = re.find(name) ?: continue
            return try {
                val g = m.groupValues
                var year = g[1].toInt(); if (year < 100) year += 2000
                val cal = java.util.Calendar.getInstance()
                cal.set(year, g[2].toInt() - 1, g[3].toInt(), g[4].toInt(), g[5].toInt(), g[6].toInt())
                cal.set(java.util.Calendar.MILLISECOND, 0)
                cal.timeInMillis
            } catch (_: Exception) { null }
        }
        return null
    }

    private fun fileModifiedTime(uri: Uri): Long? = try {
        contentResolver.query(uri, arrayOf(android.provider.MediaStore.MediaColumns.DATE_MODIFIED), null, null, null)?.use {
            if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) * 1000 else null
        }
    } catch (_: Exception) { null }

    private fun queryDisplayName(uri: Uri): String? = try {
        contentResolver.query(uri, null, null, null, null)?.use { c ->
            val idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
            if (idx >= 0 && c.moveToFirst()) c.getString(idx) else null
        }
    } catch (_: Exception) {
        null
    }

    /** 페이지가 준비되면 대기 중인 녹음을 base64 조각으로 웹앱에 주입한다. */
    private fun flushPendingAudio() {
        if (!pageLoaded) return
        val (uri, name) = pendingAudio ?: return
        pendingAudio = null

        val bytes = try {
            contentResolver.openInputStream(uri)?.use { it.readBytes() }
        } catch (_: Exception) {
            null
        }
        if (bytes == null) {
            Toast.makeText(this, "녹음 파일을 읽지 못했습니다", Toast.LENGTH_LONG).show()
            return
        }
        if (bytes.size > MAX_FILE_BYTES) {
            Toast.makeText(this, "파일이 20MB를 넘어 처리할 수 없습니다", Toast.LENGTH_LONG).show()
            return
        }

        val mime = contentResolver.getType(uri) ?: "audio/mp4"
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        val jsName = JSONObject.quote(name)
        val jsMime = JSONObject.quote(mime)

        // 통화 상대 정보를 먼저 전달 (연락처 칸 자동 입력 + AI 프롬프트 참고용)
        pendingCall?.let { call ->
            val p = JSONObject.quote(call.number)
            val t = JSONObject.quote(call.type)
            val n = JSONObject.quote(call.contactName)
            webView.evaluateJavascript(
                "window.__nativeCallInfo && window.__nativeCallInfo($p, $t, $n)", null
            )
        }
        pendingCall = null

        // evaluateJavascript는 호출 순서대로 실행되므로 begin → chunk… → end 순서가 보장된다
        webView.evaluateJavascript(
            "window.__nativeShareBegin && window.__nativeShareBegin($jsName, $jsMime)", null
        )
        var offset = 0
        while (offset < b64.length) {
            val end = minOf(offset + JS_CHUNK_CHARS, b64.length)
            webView.evaluateJavascript(
                "window.__nativeShareChunk && window.__nativeShareChunk('${b64.substring(offset, end)}')",
                null,
            )
            offset = end
        }
        webView.evaluateJavascript("window.__nativeShareEnd && window.__nativeShareEnd()", null)
    }
}
