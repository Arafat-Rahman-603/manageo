const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
} = require("expo/config-plugins");

const ANDROID_PACKAGE = "app.manageo.messenger";
const PACKAGE_DIR = ["app", "manageo", "messenger"];

const BUBBLE_CHAT_ACTIVITY_KT = `package ${ANDROID_PACKAGE}

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

class BubbleChatActivity : AppCompatActivity() {
  private var webView: WebView? = null
  private var lastLoadedUrl: String? = null
  private var fileUploadCallback: ValueCallback<Array<Uri>>? = null

  private val filePickerLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) { result ->
    val cb = fileUploadCallback
    fileUploadCallback = null
    if (cb == null) return@registerForActivityResult
    val uris = if (result.resultCode == Activity.RESULT_OK) {
      val data = result.data
      val clip = data?.clipData
      if (clip != null && clip.itemCount > 0) {
        Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
      } else {
        data?.data?.let { arrayOf(it) } ?: emptyArray()
      }
    } else {
      emptyArray()
    }
    cb.onReceiveValue(if (uris.isEmpty()) null else uris)
  }

  companion object {
    const val EXTRA_CHAT_URL = "manageo_chat_url"
    const val EXTRA_CONVERSATION_ID = "manageo_conversation_id"
    private const val ORIGIN = "https://manageo.axiomixs.com"
    private const val DEFAULT_URL = "https://manageo.axiomixs.com/dashboard/messages"

    fun sanitizeManageoUrl(raw: String?): String {
      val trimmed = (raw ?: "").trim()
      val base = when {
        trimmed.startsWith("https://manageo.axiomixs.com/") ||
          trimmed.startsWith("https://www.manageo.axiomixs.com/") -> trimmed
        trimmed.startsWith("/") -> ORIGIN + trimmed
        else -> DEFAULT_URL
      }
      return if (base.contains("bubble=")) {
        base
      } else if (base.contains("?")) {
        base + "&bubble=1"
      } else {
        base + "?bubble=1"
      }
    }

    private fun isAllowedInBubbleWebView(url: String): Boolean {
      return url.startsWith("https://manageo.axiomixs.com/") ||
        url.startsWith("https://www.manageo.axiomixs.com/") ||
        url.startsWith("about:") ||
        url.startsWith("blob:") ||
        url.startsWith("data:")
    }
  }

  private fun injectBubbleFlags(view: WebView?) {
    view?.evaluateJavascript(
      """
      try {
        window.__MANAGEO_NATIVE_APP__ = true;
        document.documentElement.classList.add("pwa-standalone", "manageo-native-app", "manageo-bubble-view");
        document.documentElement.style.setProperty("--safe-area-top", "0px");
        document.documentElement.style.setProperty("--safe-area-bottom", "0px");
        if (!window.__MANAGEO_CTX_GUARD__) {
          window.__MANAGEO_CTX_GUARD__ = true;
          document.addEventListener("contextmenu", function(e) {
            var el = e.target;
            if (el && el.closest && el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .allow-native-contextmenu')) return;
            e.preventDefault();
          });
        }
      } catch (e) {}
      """.trimIndent(),
      null
    )
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = webView
          if (wv != null && wv.canGoBack()) {
            wv.goBack()
          } else {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
          }
        }
      }
    )

    val wv = WebView(this).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
      setBackgroundColor(Color.parseColor("#0a0e1a"))
      settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        databaseEnabled = true
        cacheMode = WebSettings.LOAD_DEFAULT
        mediaPlaybackRequiresUserGesture = false
        builtInZoomControls = false
        displayZoomControls = false
        useWideViewPort = true
        loadWithOverviewMode = true
        textZoom = 100
        setSupportMultipleWindows(false)
      }
      CookieManager.getInstance().setAcceptCookie(true)
      CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

      webChromeClient = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest?) {
          if (request == null) return
          runOnUiThread {
            val granted = mutableListOf<String>()
            for (res in request.resources) {
              when (res) {
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                  if (ContextCompat.checkSelfPermission(
                      this@BubbleChatActivity,
                      Manifest.permission.RECORD_AUDIO
                    ) == PackageManager.PERMISSION_GRANTED
                  ) {
                    granted.add(res)
                  }
                }
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                  if (ContextCompat.checkSelfPermission(
                      this@BubbleChatActivity,
                      Manifest.permission.CAMERA
                    ) == PackageManager.PERMISSION_GRANTED
                  ) {
                    granted.add(res)
                  }
                }
                else -> granted.add(res)
              }
            }
            if (granted.isNotEmpty()) {
              request.grant(granted.toTypedArray())
            } else {
              request.deny()
            }
          }
        }

        override fun onShowFileChooser(
          webView: WebView?,
          callback: ValueCallback<Array<Uri>>?,
          fileChooserParams: FileChooserParams?
        ): Boolean {
          fileUploadCallback?.onReceiveValue(null)
          fileUploadCallback = callback
          return try {
            val intent = fileChooserParams?.createIntent()
              ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
              }
            filePickerLauncher.launch(intent)
            true
          } catch (_: Throwable) {
            fileUploadCallback?.onReceiveValue(null)
            fileUploadCallback = null
            false
          }
        }
      }

      setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
        try {
          if (url.startsWith("http://") || url.startsWith("https://")) {
            val req = DownloadManager.Request(Uri.parse(url)).apply {
              if (!mimetype.isNullOrBlank()) setMimeType(mimetype)
              addRequestHeader("User-Agent", userAgent ?: "Manageo")
              val cookie = CookieManager.getInstance().getCookie(url)
              if (!cookie.isNullOrBlank()) addRequestHeader("Cookie", cookie)
              val fileName = URLUtil.guessFileName(url, contentDisposition, mimetype)
              setTitle(fileName)
              setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
              setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
            }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
            dm?.enqueue(req)
          } else {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
          }
        } catch (_: Throwable) {
          // ignore download launch error
        }
      })

      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(
          view: WebView?,
          request: WebResourceRequest?
        ): Boolean {
          val url = request?.url?.toString() ?: return false
          if (isAllowedInBubbleWebView(url)) {
            return false
          }
          try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
          } catch (_: Throwable) {
            // ignore external viewer errors
          }
          return true
        }

        override fun onPageStarted(
          view: WebView?,
          url: String?,
          favicon: android.graphics.Bitmap?
        ) {
          super.onPageStarted(view, url, favicon)
          injectBubbleFlags(view)
        }

        override fun onPageFinished(view: WebView?, url: String?) {
          super.onPageFinished(view, url)
          injectBubbleFlags(view)
        }
      }
    }

    webView = wv
    setContentView(wv)
    val initialUrl = sanitizeManageoUrl(intent?.getStringExtra(EXTRA_CHAT_URL))
    lastLoadedUrl = initialUrl
    wv.loadUrl(initialUrl)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    val nextUrl = sanitizeManageoUrl(intent.getStringExtra(EXTRA_CHAT_URL))
    if (nextUrl != lastLoadedUrl) {
      lastLoadedUrl = nextUrl
      webView?.loadUrl(nextUrl)
    }
  }

  override fun onResume() {
    super.onResume()
    webView?.onResume()
  }

  override fun onPause() {
    webView?.onPause()
    super.onPause()
  }

  override fun onDestroy() {
    fileUploadCallback?.onReceiveValue(null)
    fileUploadCallback = null
    webView?.destroy()
    webView = null
    super.onDestroy()
  }
}
`;

const MANAGEO_BUBBLES_MODULE_KT = `package ${ANDROID_PACKAGE}

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.lang.ref.WeakReference
import kotlin.math.abs

class ManageoBubblesModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val activityEventListener: ActivityEventListener = object : BaseActivityEventListener() {
    override fun onNewIntent(intent: Intent) {
      val urlExtra = intent.getStringExtra("url")
      if (!urlExtra.isNullOrBlank()) {
        lastPendingUrl = urlExtra
        emitNotificationUrl(urlExtra)
      }
    }
  }

  init {
    activeReactContext = WeakReference(reactContext)
    reactContext.addActivityEventListener(activityEventListener)
  }

  companion object {
    const val BUBBLE_CHANNEL_ID = "manageo_chat_bubbles"
    private var activeReactContext: WeakReference<ReactApplicationContext>? = null
    private var lastPendingUrl: String? = null

    fun emitNotificationUrl(url: String) {
      if (url.isBlank()) return
      try {
        val ctx = activeReactContext?.get() ?: return
        if (ctx.hasActiveReactInstance()) {
          ctx
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("manageoNotificationUrl", url)
        }
      } catch (_: Throwable) {
        // ignore if JS not mounted yet
      }
    }

    fun emitFcmToken(token: String) {
      if (token.isBlank()) return
      try {
        val ctx = activeReactContext?.get() ?: return
        if (ctx.hasActiveReactInstance()) {
          ctx
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("manageoFcmTokenRefreshed", token)
        }
      } catch (_: Throwable) {
        // ignore if JS not mounted yet
      }
    }
    private val AVATAR_PALETTE = intArrayOf(
      Color.parseColor("#0e7490"),
      Color.parseColor("#2563eb"),
      Color.parseColor("#7c3aed"),
      Color.parseColor("#059669"),
      Color.parseColor("#d97706")
    )

    fun hasNotificationPermission(context: Context): Boolean {
      if (Build.VERSION.SDK_INT < 33) return true
      return ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
    }

    fun ensureChannel(
      context: Context,
      channelId: String,
      channelName: String,
      importance: Int,
      allowBubbles: Boolean
    ) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm =
        context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
          ?: return
      if (nm.getNotificationChannel(channelId) != null) return
      val channel = NotificationChannel(channelId, channelName, importance).apply {
        enableVibration(true)
        if (allowBubbles && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          description = "Messenger-style floating chat heads for incoming Manageo messages"
          setAllowBubbles(true)
        }
      }
      nm.createNotificationChannel(channel)
    }

    fun ensureBubbleChannel(context: Context) {
      ensureChannel(
        context,
        BUBBLE_CHANNEL_ID,
        "Floating Chat Bubbles",
        NotificationManager.IMPORTANCE_HIGH,
        true
      )
    }

    fun createAvatarBitmap(name: String, seed: String): Bitmap {
      val size = 128
      val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
      val canvas = Canvas(bmp)
      val bgColor = AVATAR_PALETTE[abs(seed.hashCode()) % AVATAR_PALETTE.size]
      val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = bgColor
        style = Paint.Style.FILL
      }
      canvas.drawCircle(size / 2f, size / 2f, size * 0.42f, bgPaint)

      val parts = name.trim().split(' ').filter { it.isNotBlank() }
      val initials = when {
        parts.size >= 2 -> parts.first().first().toString() + parts.last().first().toString()
        parts.isNotEmpty() -> parts.first().take(2)
        else -> "M"
      }.uppercase()

      val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 40f
        typeface = Typeface.DEFAULT_BOLD
        textAlign = Paint.Align.CENTER
      }
      val bounds = Rect()
      textPaint.getTextBounds(initials, 0, initials.length, bounds)
      val y = size / 2f - bounds.exactCenterY()
      canvas.drawText(initials, size / 2f, y, textPaint)
      return bmp
    }

    fun postChatBubble(
      context: Context,
      conversationId: String,
      senderName: String,
      messageText: String,
      targetUrl: String,
      autoExpand: Boolean
    ): Boolean {
      return try {
        if (!hasNotificationPermission(context)) {
          return false
        }
        ensureBubbleChannel(context)

        val cleanConv = conversationId.ifBlank { "manageo-chat" }
        val shortcutId = "manageo_conv_" + abs(cleanConv.hashCode())
        val cleanSender = senderName.ifBlank { "Manageo" }
        val cleanBody = messageText.ifBlank { "New message on Manageo" }
        val safeUrl = BubbleChatActivity.sanitizeManageoUrl(targetUrl)

        val avatarIcon = IconCompat.createWithAdaptiveBitmap(
          createAvatarBitmap(cleanSender, cleanConv)
        )

        val bubbleIntent = Intent(context, BubbleChatActivity::class.java).apply {
          action = Intent.ACTION_VIEW
          putExtra(BubbleChatActivity.EXTRA_CHAT_URL, safeUrl)
          putExtra(BubbleChatActivity.EXTRA_CONVERSATION_ID, shortcutId)
        }

        val requestCode = abs(shortcutId.hashCode())
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
          PendingIntent.FLAG_UPDATE_CURRENT
        }
        val bubblePendingIntent = PendingIntent.getActivity(
          context,
          requestCode,
          bubbleIntent,
          pendingFlags
        )

        val senderPerson = Person.Builder()
          .setName(cleanSender)
          .setKey(shortcutId)
          .setIcon(avatarIcon)
          .setImportant(true)
          .build()

        val selfPerson = Person.Builder()
          .setName("You")
          .setKey("manageo_self")
          .build()

        val shortcut = ShortcutInfoCompat.Builder(context, shortcutId)
          .setLongLived(true)
          .setShortLabel(cleanSender)
          .setIcon(avatarIcon)
          .setPerson(senderPerson)
          .setIntent(bubbleIntent)
          .build()

        ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)

        val bubbleMeta = NotificationCompat.BubbleMetadata.Builder(bubblePendingIntent, avatarIcon)
          .setDesiredHeight(600)
          .setAutoExpandBubble(autoExpand)
          .setSuppressNotification(false)
          .build()

        val resIcon = context.resources.getIdentifier(
          "notification_icon",
          "drawable",
          context.packageName
        )
        val smallIcon = if (resIcon != 0) resIcon else context.applicationInfo.icon

        val messagingStyle = NotificationCompat.MessagingStyle(selfPerson)
          .addMessage(cleanBody, System.currentTimeMillis(), senderPerson)

        val mainLaunchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
          ?: Intent(context, BubbleChatActivity::class.java)
        val trimmedTarget = targetUrl.trim().ifBlank { "/dashboard/messages" }
        val mainTargetUrl = trimmedTarget
          .replace("?bubble=1", "")
          .replace("&bubble=1", "")
          .ifBlank { "/dashboard/messages" }
        mainLaunchIntent.apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
          putExtra("url", mainTargetUrl)
        }
        val mainPendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
          PendingIntent.FLAG_UPDATE_CURRENT
        }
        val mainPendingIntent = PendingIntent.getActivity(
          context,
          requestCode + 10000,
          mainLaunchIntent,
          mainPendingFlags
        )

        val notif = NotificationCompat.Builder(context, BUBBLE_CHANNEL_ID)
          .setSmallIcon(smallIcon)
          .setLargeIcon(createAvatarBitmap(cleanSender, cleanConv))
          .setContentTitle(cleanSender)
          .setContentText(cleanBody)
          .setStyle(messagingStyle)
          .setShortcutId(shortcutId)
          .setBubbleMetadata(bubbleMeta)
          .setCategory(NotificationCompat.CATEGORY_MESSAGE)
          .setContentIntent(mainPendingIntent)
          .setAutoCancel(true)
          .setPriority(NotificationCompat.PRIORITY_HIGH)
          .build()

        NotificationManagerCompat.from(context).notify(requestCode, notif)
        true
      } catch (_: Throwable) {
        false
      }
    }

    fun postStandardNotification(
      context: Context,
      channelId: String,
      title: String,
      body: String,
      targetUrl: String
    ): Boolean {
      return try {
        if (!hasNotificationPermission(context)) {
          return false
        }
        val safeChannel = when (channelId) {
          "calls" -> "calls"
          "messages" -> "messages"
          else -> "reminders"
        }
        val channelName = when (safeChannel) {
          "calls" -> "Incoming Calls"
          "messages" -> "Messages"
          else -> "Reminders & Alerts"
        }
        ensureChannel(
          context,
          safeChannel,
          channelName,
          NotificationManager.IMPORTANCE_HIGH,
          false
        )

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
          ?: Intent(context, BubbleChatActivity::class.java)
        launchIntent.apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
          putExtra("url", targetUrl)
        }
        val notifId = abs((safeChannel + title + System.currentTimeMillis().toString()).hashCode())
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
          PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pi = PendingIntent.getActivity(context, notifId, launchIntent, pendingFlags)

        val resIcon = context.resources.getIdentifier(
          "notification_icon",
          "drawable",
          context.packageName
        )
        val smallIcon = if (resIcon != 0) resIcon else context.applicationInfo.icon

        val builder = NotificationCompat.Builder(context, safeChannel)
          .setSmallIcon(smallIcon)
          .setContentTitle(title.ifBlank { "Manageo" })
          .setContentText(body.ifBlank { "You have a new Manageo update" })
          .setStyle(NotificationCompat.BigTextStyle().bigText(body.ifBlank { "You have a new Manageo update" }))
          .setContentIntent(pi)
          .setAutoCancel(true)
          .setDefaults(NotificationCompat.DEFAULT_ALL)
          .setPriority(NotificationCompat.PRIORITY_MAX)

        if (safeChannel == "calls") {
          builder.setCategory(NotificationCompat.CATEGORY_CALL)
        } else {
          builder.setCategory(NotificationCompat.CATEGORY_REMINDER)
        }

        NotificationManagerCompat.from(context).notify(notifId, builder.build())
        true
      } catch (_: Throwable) {
        false
      }
    }
  }

  override fun getName(): String = "ManageoBubbles"

  private fun hasNotificationPermission(): Boolean =
    Companion.hasNotificationPermission(reactApplicationContext)

  private fun ensureBubbleChannel() {
    Companion.ensureBubbleChannel(reactApplicationContext)
  }

  private fun resolveBubbleStatusJson(): JSONObject {
    ensureBubbleChannel()
    val nm =
      reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    val notificationsEnabled =
      hasNotificationPermission() &&
        NotificationManagerCompat.from(reactApplicationContext).areNotificationsEnabled()

    val systemBubblesEnabled = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Settings.Secure.getInt(reactApplicationContext.contentResolver, "notification_bubbles", 1) == 1
      } else {
        true
      }
    } catch (_: Throwable) {
      true
    }

    val appBubblePreference = when {
      nm == null -> "none"
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> when (nm.bubblePreference) {
        NotificationManager.BUBBLE_PREFERENCE_ALL -> "all"
        NotificationManager.BUBBLE_PREFERENCE_SELECTED -> "selected"
        else -> "none"
      }
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> {
        @Suppress("DEPRECATION")
        if (nm.areBubblesAllowed()) "all" else "none"
      }
      else -> "none"
    }

    val channelCanBubble = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && nm != null) {
      try {
        nm.getNotificationChannel(BUBBLE_CHANNEL_ID)?.canBubble() ?: true
      } catch (_: Throwable) {
        true
      }
    } else {
      false
    }

    val supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    val ready =
      supported &&
        notificationsEnabled &&
        systemBubblesEnabled &&
        channelCanBubble &&
        (appBubblePreference == "all" || appBubblePreference == "selected")

    return JSONObject().apply {
      put("sdkInt", Build.VERSION.SDK_INT)
      put("androidVersion", Build.VERSION.RELEASE ?: "")
      put("manufacturer", (Build.MANUFACTURER ?: "").lowercase())
      put("supported", supported)
      put("notificationsEnabled", notificationsEnabled)
      put("systemBubblesEnabled", systemBubblesEnabled)
      put("appBubblePreference", appBubblePreference)
      put("channelCanBubble", channelCanBubble)
      put("ready", ready)
    }
  }

  @ReactMethod
  fun getBubbleStatus(promise: Promise) {
    try {
      promise.resolve(resolveBubbleStatusJson().toString())
    } catch (_: Throwable) {
      promise.resolve(JSONObject().apply { put("supported", false); put("ready", false) }.toString())
    }
  }

  @ReactMethod
  fun areBubblesAllowed(promise: Promise) {
    try {
      promise.resolve(resolveBubbleStatusJson().optBoolean("ready", false))
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openBubbleSettings(promise: Promise) {
    try {
      ensureBubbleChannel()
      val pkg = reactApplicationContext.packageName
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Intent(Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, pkg)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = android.net.Uri.parse("package:" + pkg)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      }
      reactApplicationContext.startActivity(intent)
      promise.resolve(true)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openSystemBubbleSettings(promise: Promise) {
    try {
      ensureBubbleChannel()
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(Settings.ACTION_ALL_APPS_NOTIFICATION_SETTINGS).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      } else {
        Intent(Settings.ACTION_SETTINGS).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
      }
      reactApplicationContext.startActivity(intent)
      promise.resolve(true)
    } catch (_: Throwable) {
      openBubbleSettings(promise)
    }
  }

  @ReactMethod
  fun getFcmToken(promise: Promise) {
    try {
      FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
        if (task.isSuccessful) {
          promise.resolve(task.result ?: "")
        } else {
          promise.resolve("")
        }
      }
    } catch (_: Throwable) {
      promise.resolve("")
    }
  }

  @ReactMethod
  fun getInitialNotificationUrl(promise: Promise) {
    try {
      val activityUrl = currentActivity?.intent?.getStringExtra("url")
      if (!activityUrl.isNullOrBlank()) {
        currentActivity?.intent?.removeExtra("url")
        lastPendingUrl = null
        promise.resolve(activityUrl)
        return
      }
      val pending = lastPendingUrl
      lastPendingUrl = null
      promise.resolve(pending ?: "")
    } catch (_: Throwable) {
      promise.resolve("")
    }
  }

  @ReactMethod
  fun showChatBubble(
    conversationId: String,
    senderName: String,
    messageText: String,
    targetUrl: String,
    autoExpand: Boolean,
    promise: Promise
  ) {
    val ok = Companion.postChatBubble(
      reactApplicationContext,
      conversationId,
      senderName,
      messageText,
      targetUrl,
      autoExpand
    )
    promise.resolve(ok)
  }

  @Suppress("DEPRECATION")
  @ReactMethod
  fun setCallAudioRoute(mode: String, promise: Promise) {
    try {
      val am = reactApplicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      if (am == null) {
        promise.resolve(false)
        return
      }
      val normalized = mode.trim().lowercase()
      if (normalized == "reset") {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          try {
            am.clearCommunicationDevice()
          } catch (_: Throwable) {}
        }
        try {
          am.isSpeakerphoneOn = false
          am.stopBluetoothSco()
          am.isBluetoothScoOn = false
          am.mode = AudioManager.MODE_NORMAL
        } catch (_: Throwable) {}
        promise.resolve(true)
        return
      }

      am.mode = AudioManager.MODE_IN_COMMUNICATION

      var routed = false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        try {
          val devices = am.availableCommunicationDevices
          val target: AudioDeviceInfo? = when (normalized) {
            "loudspeaker" -> devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            "bluetooth" ->
              devices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                  it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
              }
            else ->
              devices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                  it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                  it.type == AudioDeviceInfo.TYPE_USB_HEADSET
              } ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
          }
          if (target != null) {
            routed = am.setCommunicationDevice(target)
          }
          am.isSpeakerphoneOn = (normalized == "loudspeaker")
        } catch (_: Throwable) {
          routed = false
        }
      }

      if (!routed) {
        when (normalized) {
          "loudspeaker" -> {
            am.stopBluetoothSco()
            am.isBluetoothScoOn = false
            am.isSpeakerphoneOn = true
          }
          "bluetooth" -> {
            am.isSpeakerphoneOn = false
            am.startBluetoothSco()
            am.isBluetoothScoOn = true
          }
          else -> {
            am.stopBluetoothSco()
            am.isBluetoothScoOn = false
            am.isSpeakerphoneOn = false
          }
        }
      }
      promise.resolve(true)
    } catch (_: Throwable) {
      promise.resolve(false)
    }
  }
}
`;

const MANAGEO_FIREBASE_MESSAGING_SERVICE_KT = `package ${ANDROID_PACKAGE}

import android.app.ActivityManager
import android.content.Context
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class ManageoFirebaseMessagingService : FirebaseMessagingService() {
  private fun isAppInForeground(context: Context): Boolean {
    return try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
      val procs = am.runningAppProcesses ?: return false
      procs.any {
        it.processName == context.packageName &&
          it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
      }
    } catch (_: Throwable) {
      false
    }
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    super.onMessageReceived(remoteMessage)
    val data = remoteMessage.data
    val notifType = data["type"] ?: ""
    val title = data["title"] ?: remoteMessage.notification?.title ?: "Manageo"
    val body = data["body"] ?: remoteMessage.notification?.body ?: "You have a new update"
    val targetUrl = data["url"] ?: data["link"] ?: "https://manageo.axiomixs.com/dashboard"
    val entityId = data["entityId"] ?: data["conversationId"] ?: "manageo-chat"
    val channelId = data["channelId"] ?: "reminders"

    if (notifType == "comm_message" && isAppInForeground(applicationContext)) {
      return
    }

    if (notifType == "comm_message" || notifType == "bubble_test") {
      val shown = ManageoBubblesModule.postChatBubble(
        applicationContext,
        entityId,
        title,
        body,
        targetUrl,
        notifType == "bubble_test"
      )
      if (!shown) {
        ManageoBubblesModule.postStandardNotification(
          applicationContext,
          "messages",
          title,
          body,
          targetUrl
        )
      }
      return
    }

    val resolvedChannel = if (notifType == "comm_call" || notifType == "ai_incident" || channelId == "calls") {
      "calls"
    } else if (channelId == "messages") {
      "messages"
    } else {
      "reminders"
    }

    ManageoBubblesModule.postStandardNotification(
      applicationContext,
      resolvedChannel,
      title,
      body,
      targetUrl
    )
  }

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    ManageoBubblesModule.emitFcmToken(token)
  }
}
`;

const MANAGEO_BUBBLES_PACKAGE_KT = `package ${ANDROID_PACKAGE}

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class ManageoBubblesPackage : ReactPackage {
  override fun createNativeModules(
    reactContext: ReactApplicationContext
  ): List<NativeModule> = listOf(ManageoBubblesModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext
  ): List<ViewManager<*, *>> = emptyList()
}
`;

function withAndroidChatBubbles(config) {
  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults;
    const app = manifest.manifest?.application?.[0];
    if (!app) return modConfig;

    app.activity = app.activity || [];
    const alreadyExists = app.activity.some(
      (act) => act?.$?.["android:name"] === ".BubbleChatActivity"
    );
    if (!alreadyExists) {
      app.activity.push({
        $: {
          "android:name": ".BubbleChatActivity",
          "android:exported": "false",
          "android:allowEmbedded": "true",
          "android:documentLaunchMode": "always",
          "android:resizeableActivity": "true",
          "android:theme": "@style/AppTheme",
          "android:configChanges":
            "keyboard|keyboardHidden|orientation|screenSize|screenLayout|smallestScreenSize|density|uiMode",
          "android:windowSoftInputMode": "adjustResize",
        },
      });
    }

    app.service = app.service || [];
    const fcmServiceExists = app.service.some(
      (svc) => svc?.$?.["android:name"] === ".ManageoFirebaseMessagingService"
    );
    if (!fcmServiceExists) {
      app.service.push({
        $: {
          "android:name": ".ManageoFirebaseMessagingService",
          "android:exported": "false",
        },
        "intent-filter": [
          {
            $: {
              "android:priority": "500",
            },
            action: [
              {
                $: {
                  "android:name": "com.google.firebase.MESSAGING_EVENT",
                },
              },
            ],
          },
        ],
      });
    }
    return modConfig;
  });

  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes("com.google.firebase:firebase-messaging")) {
      contents = contents.replace(
        /dependencies\s*\{/,
        'dependencies {\n    implementation "com.google.firebase:firebase-messaging:24.0.1"'
      );
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes("ManageoBubblesPackage()")) {
      if (contents.includes("PackageList(this).packages.apply {")) {
        contents = contents.replace(
          "PackageList(this).packages.apply {",
          "PackageList(this).packages.apply {\n              add(ManageoBubblesPackage())"
        );
      } else if (contents.includes("return PackageList(this).packages")) {
        contents = contents.replace(
          "return PackageList(this).packages",
          "return PackageList(this).packages.apply { add(ManageoBubblesPackage()) }"
        );
      }
      modConfig.modResults.contents = contents;
    }
    return modConfig;
  });

  config = withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const targetDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        ...PACKAGE_DIR
      );
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(
        path.join(targetDir, "BubbleChatActivity.kt"),
        BUBBLE_CHAT_ACTIVITY_KT,
        "utf8"
      );
      fs.writeFileSync(
        path.join(targetDir, "ManageoBubblesModule.kt"),
        MANAGEO_BUBBLES_MODULE_KT,
        "utf8"
      );
      fs.writeFileSync(
        path.join(targetDir, "ManageoBubblesPackage.kt"),
        MANAGEO_BUBBLES_PACKAGE_KT,
        "utf8"
      );
      fs.writeFileSync(
        path.join(targetDir, "ManageoFirebaseMessagingService.kt"),
        MANAGEO_FIREBASE_MESSAGING_SERVICE_KT,
        "utf8"
      );
      return modConfig;
    },
  ]);

  return config;
}

module.exports = withAndroidChatBubbles;
module.exports.BUBBLE_CHAT_ACTIVITY_KT = BUBBLE_CHAT_ACTIVITY_KT;
module.exports.MANAGEO_BUBBLES_MODULE_KT = MANAGEO_BUBBLES_MODULE_KT;
module.exports.MANAGEO_FIREBASE_MESSAGING_SERVICE_KT = MANAGEO_FIREBASE_MESSAGING_SERVICE_KT;
