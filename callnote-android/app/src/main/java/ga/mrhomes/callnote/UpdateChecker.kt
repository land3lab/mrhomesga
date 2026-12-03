package ga.mrhomes.callnote

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * 앱이 스스로 새 버전을 확인하고, 사용자가 [업데이트] 한 번만 누르면 받아서 설치하도록 돕는다.
 * (안드로이드는 사이드로드 앱의 "완전 무음 설치"는 허용하지 않아, 마지막 설치 확인 한 번은 사용자가 누른다.)
 */
object UpdateChecker {
    private const val VERSION_URL = "https://land3lab.github.io/mrhomesga/callnote/app-version.json"
    private const val RECHECK_INTERVAL_MS = 20 * 60 * 1000L // 20분마다 재확인
    private var lastCheckAt = 0L
    private var pendingApkUrl: String? = null // 설치 권한 켜고 돌아왔을 때 이어서 설치

    fun checkInBackground(activity: Activity) {
        // 포그라운드 서비스로 프로세스가 오래 살아 있어도, 앱을 열 때마다(최대 20분 간격) 다시 확인한다.
        val now = System.currentTimeMillis()
        if (now - lastCheckAt < RECHECK_INTERVAL_MS) return
        lastCheckAt = now
        Thread {
            try {
                val j = JSONObject(fetch(VERSION_URL))
                val remoteCode = j.getInt("versionCode")
                val localCode = currentVersionCode(activity)
                if (remoteCode <= localCode) return@Thread
                val apkUrl = j.getString("apk")
                val versionName = j.optString("versionName", "")
                val notes = j.optString("notes", "")
                activity.runOnUiThread { promptUpdate(activity, apkUrl, versionName, notes) }
            } catch (_: Exception) {
                // 네트워크 실패 등은 조용히 무시 — 다음 실행 때 다시 확인한다
            }
        }.start()
    }

    /** 설치 권한을 켜고 앱으로 돌아왔을 때 중단됐던 설치를 이어서 진행한다. */
    fun resumePendingInstall(activity: Activity) {
        val url = pendingApkUrl ?: return
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) return
        pendingApkUrl = null
        downloadAndInstall(activity, url)
    }

    private fun currentVersionCode(activity: Activity): Int {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        return if (Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt()
        else @Suppress("DEPRECATION") info.versionCode
    }

    private fun promptUpdate(activity: Activity, apkUrl: String, versionName: String, notes: String) {
        if (activity.isFinishing) return
        val msg = (if (notes.isNotBlank()) "$notes\n\n" else "") +
            "[업데이트]를 누르면 새 버전을 받아 설치합니다. (설치 화면에서 한 번만 더 눌러주시면 됩니다)"
        AlertDialog.Builder(activity)
            .setTitle(if (versionName.isNotBlank()) "새 버전 $versionName 업데이트" else "새 버전 업데이트")
            .setMessage(msg)
            .setPositiveButton("업데이트") { _, _ -> downloadAndInstall(activity, apkUrl) }
            .setNegativeButton("나중에", null)
            .show()
    }

    private fun downloadAndInstall(activity: Activity, apkUrl: String) {
        // 안드로이드 8+ : '이 출처 앱 설치 허용'이 꺼져 있으면 먼저 켜도록 안내
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
            pendingApkUrl = apkUrl
            AlertDialog.Builder(activity)
                .setTitle("설치 허용이 필요해요")
                .setMessage("업데이트를 설치하려면 '이 출처의 앱 설치'를 켜 주세요.\n[설정 열기] → 매통이 허용 → 뒤로 오면 자동으로 설치가 이어집니다.")
                .setPositiveButton("설정 열기") { _, _ ->
                    try {
                        activity.startActivity(
                            Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:${activity.packageName}"),
                            ),
                        )
                    } catch (_: Exception) {}
                }
                .setNegativeButton("취소") { _, _ -> pendingApkUrl = null }
                .show()
            return
        }
        val progress = AlertDialog.Builder(activity)
            .setTitle("업데이트 받는 중…")
            .setMessage("잠시만 기다려 주세요.")
            .setCancelable(false)
            .show()
        Thread {
            try {
                val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
                val apk = File(dir, "callnote-latest.apk")
                if (apk.exists()) apk.delete()
                downloadTo(apkUrl, apk)
                activity.runOnUiThread {
                    progress.dismiss()
                    launchInstaller(activity, apk)
                }
            } catch (_: Exception) {
                activity.runOnUiThread {
                    progress.dismiss()
                    AlertDialog.Builder(activity)
                        .setTitle("업데이트 받기 실패")
                        .setMessage("인터넷을 확인한 뒤 다시 시도하거나, Releases 페이지에서 직접 설치해 주세요.")
                        .setPositiveButton("확인", null)
                        .show()
                }
            }
        }.start()
    }

    private fun launchInstaller(activity: Activity, apk: File) {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try { activity.startActivity(intent) } catch (_: Exception) {}
    }

    /** 리다이렉트(github → release-assets)를 직접 따라가며 내려받는다. */
    private fun downloadTo(url: String, dest: File) {
        var current = url
        var redirects = 0
        while (true) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20000
                readTimeout = 60000
                setRequestProperty("User-Agent", "callnote-updater")
            }
            val code = conn.responseCode
            if (code in 300..399) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc.isNullOrBlank() || redirects++ > 5) throw IllegalStateException("too many redirects")
                current = loc
                continue
            }
            if (code != 200) { conn.disconnect(); throw IllegalStateException("HTTP $code") }
            conn.inputStream.use { input -> dest.outputStream().use { out -> input.copyTo(out) } }
            conn.disconnect()
            return
        }
    }

    private fun fetch(url: String): String {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15000
            readTimeout = 15000
            setRequestProperty("User-Agent", "callnote-updater")
        }
        try {
            if (conn.responseCode != 200) throw IllegalStateException("HTTP ${conn.responseCode}")
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }
}
