package ga.mrhomes.callnote

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat

object NotifyHelper {
    // 조용한 채널(배너로 튀어나오지 않음) — 백그라운드 자동 정리로 바뀌어 더는 전체화면이 필요 없다.
    // 기존 HIGH 채널은 생성 후 중요도 변경이 반영되지 않으므로 새 채널 id를 쓴다.
    private const val CHANNEL_ID = "callnote_recording_quiet"
    private const val NOTIFICATION_ID = 1004

    fun showRecordingNotification(context: Context, audioUri: Uri, fileName: String, call: CallInfo?) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        // 예전 시끄러운 채널은 정리
        try { nm.deleteNotificationChannel("callnote_recording") } catch (_: Exception) {}
        nm.createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                "통화 녹음 정리",
                NotificationManager.IMPORTANCE_LOW,
            ).apply { description = "통화가 끝나면 백그라운드에서 조용히 정리합니다"; setShowBadge(false) }
        )

        val openIntent = Intent(context, MainActivity::class.java).apply {
            action = MainActivity.ACTION_PROCESS_RECORDING
            putExtra(MainActivity.EXTRA_AUDIO_URI, audioUri.toString())
            putExtra(MainActivity.EXTRA_AUDIO_NAME, fileName)
            if (call != null) {
                putExtra(MainActivity.EXTRA_CALL_PHONE, call.number)
                putExtra(MainActivity.EXTRA_CALL_TYPE, call.type)
                putExtra(MainActivity.EXTRA_CALL_NAME, call.contactName)
            }
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val pending = PendingIntent.getActivity(
            context,
            (System.currentTimeMillis() % Int.MAX_VALUE).toInt(),
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val who = call?.let {
            listOf(it.contactName, it.number).filter { s -> s.isNotBlank() }.joinToString(" ")
        }?.takeIf { it.isNotBlank() }
        // 화면을 띄우지 않는다 — 정리는 백그라운드(MonitorService)에서 조용히 처리한다.
        // 이 알림은 안내용이며, 탭하면 매통이가 열려 확인/보완할 수 있다(중복은 웹에서 자동 방지).
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle(if (who != null) "$who 통화 녹음 도착" else "통화 녹음 도착")
            .setContentText("매통이가 백그라운드에서 정리합니다")
            .setStyle(
                NotificationCompat.BigTextStyle()
                    .bigText("$fileName\n매통이가 화면을 열지 않고 자동으로 정리·저장합니다. 짧거나 내용 없는 통화는 저장하지 않습니다. (탭하면 매통이가 열려요)")
            )
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

        try {
            nm.notify(NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
            // 알림 권한 미허용 — 앱을 열어 권한을 허용해야 한다
        }
    }
}
