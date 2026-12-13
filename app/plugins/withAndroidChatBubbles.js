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

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity

class BubbleChatActivity : AppCompatActivity() {
  private var webView: WebView? = null

  companion object {
    const val EXTRA_CHAT_URL = "manageo_chat_url"
    const val EXTRA_CONVERSATION_ID = "manageo_conversation_id"
    private const val DEFAULT_URL = "https://manageo.axiomixs.com/dashboard/messages"

    fun sanitizeManageoUrl(raw: String?): String {
      val trimmed = (raw ?: "").trim()
      val base = if (trimmed.startsWith("https://manageo.axiomixs.com/")) {
        trimmed
      } else {
        DEFAULT_URL
      }
      return if (base.contains("bubble=")) {
        base
      } else if (base.contains("?")) {
        base + "&bubble=1"
      } else {
        base + "?bubble=1"
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val wv = WebView(this).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
      setBackgroundColor(Color.parseColor("#0a0e1a"))
      settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        cacheMode = WebSettings.LOAD_DEFAULT
        mediaPlaybackRequiresUserGesture = false
        textZoom = 100
        setSupportMultipleWindows(false)
      }
      CookieManager.getInstance().setAcceptCookie(true)
      CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(
          view: WebView?,
          request: WebResourceRequest?
        ): Boolean {
          val url = request?.url?.toString() ?: return false
          return !url.startsWith("https://manageo.axiomixs.com/")
        }

        override fun onPageFinished(view: WebView?, url: String?) {
          super.onPageFinished(view, url)
          view?.evaluateJavascript(
            """
            try {
              window.__MANAGEO_NATIVE_APP__ = true;
              document.documentElement.classList.add("pwa-standalone", "manageo-native-app", "manageo-bubble-view");
            } catch (e) {}
            """.trimIndent(),
            null
          )
        }
      }
    }

    webView = wv
    setContentView(wv)
    wv.loadUrl(sanitizeManageoUrl(intent?.getStringExtra(EXTRA_CHAT_URL)))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    webView?.loadUrl(sanitizeManageoUrl(intent.getStringExtra(EXTRA_CHAT_URL)))
  }

  override fun onDestroy() {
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
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import kotlin.math.abs

class ManageoBubblesModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val BUBBLE_CHANNEL_ID = "manageo_chat_bubbles"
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

        val notif = NotificationCompat.Builder(context, BUBBLE_CHANNEL_ID)
          .setSmallIcon(smallIcon)
          .setLargeIcon(createAvatarBitmap(cleanSender, cleanConv))
          .setContentTitle(cleanSender)
          .setContentText(cleanBody)
          .setStyle(messagingStyle)
          .setShortcutId(shortcutId)
          .setBubbleMetadata(bubbleMeta)
          .setCategory(NotificationCompat.CATEGORY_MESSAGE)
          .setContentIntent(bubblePendingIntent)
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
}
`;

const MANAGEO_FIREBASE_MESSAGING_SERVICE_KT = `package ${ANDROID_PACKAGE}

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class ManageoFirebaseMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    super.onMessageReceived(remoteMessage)
    val data = remoteMessage.data
    val notifType = data["type"] ?: ""
    val title = data["title"] ?: remoteMessage.notification?.title ?: "Manageo"
    val body = data["body"] ?: remoteMessage.notification?.body ?: "You have a new update"
    val targetUrl = data["url"] ?: data["link"] ?: "https://manageo.axiomixs.com/dashboard"
    val entityId = data["entityId"] ?: data["conversationId"] ?: "manageo-chat"
    val channelId = data["channelId"] ?: "reminders"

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
            "keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode",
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
