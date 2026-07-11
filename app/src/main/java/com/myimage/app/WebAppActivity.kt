package com.myimage.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import java.io.File
import java.io.FileOutputStream

/**
 * myImage — 얇은 WebView 셸 (요건 3·4·9·15·17)
 * assets/ 의 웹앱(index.html 등)을 그대로 로드한다. 웹앱만 교체하며 반복 개발.
 * - 뒤로가기는 JS(window.__onAndroidBack)로 위임 → 웹앱의 화면스택/종료확인 사용(요건 9).
 * - <input type=file> 지원: onShowFileChooser → 시스템 이미지 선택기(복수 선택).
 * - AndroidBridge.saveFile(): 변환 결과를 Download/<하위경로>/ 에 저장(요건 17).
 * - AndroidBridge.exitApp(): 웹앱이 종료 확인 후 호출.
 */
class WebAppActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickFiles = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        val data = result.data
        val uris = mutableListOf<Uri>()
        if (result.resultCode == RESULT_OK && data != null) {
            data.clipData?.let { clip -> for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri) }
            if (uris.isEmpty()) data.data?.let { uris.add(it) }
        }
        cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        setContentView(web)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            mediaPlaybackRequiresUserGesture = false
        }
        web.webViewClient = WebViewClient()
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?, callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    val intent = params?.createIntent()?.apply {
                        putExtra(android.content.Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    pickFiles.launch(intent)
                    true
                } catch (e: Exception) {
                    fileCallback = null
                    Toast.makeText(this@WebAppActivity, "파일 선택기를 열 수 없습니다", Toast.LENGTH_SHORT).show()
                    false
                }
            }
        }
        web.addJavascriptInterface(Bridge(), "AndroidBridge")

        // API 26–28 저장 권한 (Q+ 는 MediaStore 로 권한 불필요)
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P &&
            ActivityCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE)
            != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 1001)
        }

        // 뒤로가기 → 웹앱으로 위임 (요건 9)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.__onAndroidBack && window.__onAndroidBack();", null)
            }
        })

        web.loadUrl("file:///android_asset/index.html")
    }

    inner class Bridge {
        @android.webkit.JavascriptInterface
        fun exitApp() { runOnUiThread { finishAffinity() } }   // 웹앱 종료 확인 후 호출

        /**
         * 요건 17: Download/<subDir>/ 에 저장. subDir 은 웹앱 설정의 저장 경로("Download/myImage" 등).
         * @return 저장 표시용 경로 문자열, 실패 시 "" 반환.
         */
        @android.webkit.JavascriptInterface
        fun saveFile(fileName: String, base64Data: String, mimeType: String, subDir: String): String {
            return try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val rel = subDir.trim('/').ifEmpty { "Download/myImage" }
                    .let { if (it.startsWith("Download")) it else "Download/$it" }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                        put(MediaStore.Downloads.MIME_TYPE, mimeType)
                        put(MediaStore.Downloads.RELATIVE_PATH, rel)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return ""
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return ""
                    "$rel/$fileName"
                } else {
                    val sub = rel.removePrefix("Download").trim('/')
                    val dir = File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), sub
                    ).apply { mkdirs() }
                    val f = File(dir, fileName)
                    FileOutputStream(f).use { it.write(bytes) }
                    f.absolutePath
                }
            } catch (e: Exception) {
                ""
            }
        }
    }

    override fun onDestroy() { web.destroy(); super.onDestroy() }
}
