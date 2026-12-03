package ga.mrhomes.callnote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.util.Base64
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.app.NotificationCompat
import org.json.JSONObject

/**
 * 항상 떠 있는 지속 알림("매통이 실행 중")으로 앱이 통화 감지 대기 중임을 알린다.
 * 또한 보이지 않는 WebView를 하나 품고 있어, 통화 녹음을 화면을 열지 않고
 * 백그라운드에서 조용히 정리·저장한다(ACTION_PROCESS).
 * 앱 실행 시(MainActivity)와 기기 부팅 시(BootReceiver) 모두에서 시작된다.
 */
class MonitorService : Service() {
    private var web: WebView? = null
    private var pageLoaded = false
    // 페이지가 다 뜨기 전에 도착한 녹음을 담아 두었다가 로드 후 처리
    private val pending = ArrayDeque<Triple<Uri, String, CallInfo?>>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureWebView() // 미리 띄워 두어 통화가 끝나면 바로 처리되게 한다
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIF_ID, buildNotification())
        if (intent?.action == ACTION_PROCESS) {
            val uriStr = intent.getStringExtra(MainActivity.EXTRA_AUDIO_URI)
            if (uriStr != null) {
                val name = intent.getStringExtra(MainActivity.EXTRA_AUDIO_NAME) ?: "통화녹음.m4a"
                val phone = intent.getStringExtra(MainActivity.EXTRA_CALL_PHONE) ?: ""
                val call = if (phone.isNotBlank()) {
                    CallInfo(
                        phone,
                        intent.getStringExtra(MainActivity.EXTRA_CALL_TYPE) ?: "",
                        intent.getStringExtra(MainActivity.EXTRA_CALL_NAME) ?: "",
                    )
                } else null
                enqueue(Uri.parse(uriStr), name, call)
            }
        }
        return START_STICKY // 시스템이 종료해도 다시 살아난다
    }

    private fun ensureWebView() {
        if (web != null) return
        try {
            val w = WebView(this)
            with(w.settings) {
                javaScriptEnabled = true
                domStorageEnabled = true // 설정·기록(localStorage/IndexedDB) — 화면 앱과 공유됨
                mediaPlaybackRequiresUserGesture = true
            }
            w.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    pageLoaded = true
                    drainPending()
                }
            }
            w.loadUrl(MainActivity.APP_URL)
            web = w
        } catch (_: Throwable) {
            web = null // WebView 초기화 실패 — 알림 탭(액티비티) 경로로 대체된다
        }
    }

    private fun enqueue(uri: Uri, name: String, call: CallInfo?) {
        ensureWebView()
        pending.addLast(Triple(uri, name, call))
        if (pageLoaded) drainPending()
    }

    private fun drainPending() {
        val w = web ?: return
        while (pending.isNotEmpty()) {
            val (uri, name, call) = pending.removeFirst()
            injectRecording(w, uri, name, call)
        }
    }

    /** 녹음 파일을 base64 조각으로 WebView에 주입 → 웹앱이 자동 정리·저장(자동변환 모드일 때). */
    private fun injectRecording(w: WebView, uri: Uri, name: String, call: CallInfo?) {
        val bytes = try {
            contentResolver.openInputStream(uri)?.use { it.readBytes() }
        } catch (_: Exception) {
            null
        } ?: return
        if (bytes.size > MAX_FILE_BYTES) return // 20MB 초과 대용량은 화면 앱(탭)에서 처리
        val mime = contentResolver.getType(uri) ?: "audio/mp4"
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        val jsName = JSONObject.quote(name)
        val jsMime = JSONObject.quote(mime)
        call?.let {
            w.evaluateJavascript(
                "window.__nativeCallInfo && window.__nativeCallInfo(" +
                    "${JSONObject.quote(it.number)}, ${JSONObject.quote(it.type)}, ${JSONObject.quote(it.contactName)})",
                null,
            )
        }
        w.evaluateJavascript(
            "window.__nativeShareBegin && window.__nativeShareBegin($jsName, $jsMime)", null,
        )
        var offset = 0
        while (offset < b64.length) {
            val end = minOf(offset + JS_CHUNK_CHARS, b64.length)
            w.evaluateJavascript(
                "window.__nativeShareChunk && window.__nativeShareChunk('${b64.substring(offset, end)}')",
                null,
            )
            offset = end
        }
        w.evaluateJavascript("window.__nativeShareEnd && window.__nativeShareEnd()", null)
    }

    override fun onDestroy() {
        try { web?.destroy() } catch (_: Exception) {}
        web = null
        super.onDestroy()
    }

    private fun buildNotification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "매통이 자동 감지", NotificationManager.IMPORTANCE_LOW).apply {
                description = "통화 종료를 감지해 자동으로 매물 정리를 도와줍니다"
                setShowBadge(false)
            }
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle("매통이 실행 중")
            .setContentText("통화가 끝나면 자동으로 정리를 도와드려요")
            .setContentIntent(open)
            .setOngoing(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val CHANNEL = "callnote_monitor"
        private const val NOTIF_ID = 1010
        const val ACTION_PROCESS = "ga.mrhomes.callnote.PROCESS_IN_BG"
        private const val MAX_FILE_BYTES = 19L * 1024 * 1024
        private const val JS_CHUNK_CHARS = 256 * 1024

        fun start(ctx: Context) {
            val i = Intent(ctx, MonitorService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
            } catch (_: Exception) {
                // 배경에서 시작 제한에 걸리면 조용히 무시 (앱을 한 번 열면 다시 시작됨)
            }
        }

        /** 통화 녹음을 화면을 열지 않고 백그라운드에서 정리하도록 서비스에 넘긴다. */
        fun process(ctx: Context, audioUri: Uri, name: String, call: CallInfo?) {
            val i = Intent(ctx, MonitorService::class.java).apply {
                action = ACTION_PROCESS
                putExtra(MainActivity.EXTRA_AUDIO_URI, audioUri.toString())
                putExtra(MainActivity.EXTRA_AUDIO_NAME, name)
                if (call != null) {
                    putExtra(MainActivity.EXTRA_CALL_PHONE, call.number)
                    putExtra(MainActivity.EXTRA_CALL_TYPE, call.type)
                    putExtra(MainActivity.EXTRA_CALL_NAME, call.contactName)
                }
            }
            try {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
            } catch (_: Exception) {
            }
        }
    }
}
