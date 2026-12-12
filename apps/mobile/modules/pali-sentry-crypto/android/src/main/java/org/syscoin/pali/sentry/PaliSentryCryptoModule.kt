package org.syscoin.pali.sentry

import android.annotation.SuppressLint
import android.database.sqlite.SQLiteDatabase
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Build
import android.webkit.*
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.sharedobjects.SharedObject
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

private enum class SentryFailure(val wireCode: String) {
  READINESS_TIMEOUT("ERR_PALI_NATIVE_READINESS_TIMEOUT"),
  JOB_TIMEOUT("ERR_PALI_NATIVE_JOB_TIMEOUT"),
  SDK_JOB_TIMEOUT("ERR_PALI_NATIVE_SDK_JOB_TIMEOUT"),
  DISPOSAL_TIMEOUT("ERR_PALI_NATIVE_DISPOSAL_TIMEOUT")
}
private class SentryException(failure: SentryFailure? = null) :
  CodedException(failure?.wireCode ?: "ERR_SENTRY", "SENTRY_EXECUTION_UNAVAILABLE", null)

private fun readSentryResource(stream: InputStream, limit: Int): ByteArray {
  val output = ByteArrayOutputStream()
  val chunk = ByteArray(8192)
  while (true) {
    val count = stream.read(chunk)
    if (count < 0) break
    check(output.size() + count <= limit)
    output.write(chunk, 0, count)
  }
  return output.toByteArray()
}

private object SentryAdmission {
  private var owner: PaliSentryHost? = null
  private var poisoned = false
  private var foreground = true

  @Synchronized fun acquire(context: ReactContext): PaliSentryHost {
    check(foreground && !poisoned && owner == null) { "SENTRY_EXECUTION_UNAVAILABLE" }
    return PaliSentryHost(context).also { owner = it }
  }

  @Synchronized fun release(host: PaliSentryHost, clean: Boolean) {
    if (owner !== host) return
    poisoned = poisoned || !clean
    owner = null
  }

  fun background() {
    val current = synchronized(this) { foreground = false; owner }
    current?.close()
  }
  @Synchronized fun resume() { foreground = true }
}

private class SentryResources(private val context: Context, private val origin: String) {
  private var retired = false
  private var activeReads = 0
  private var drainRequested = false
  private var onDrained: (() -> Unit)? = null
  private val main = Handler(Looper.getMainLooper())
  private val assets: JSONObject

  init {
    val manifest = context.assets.open("pali-sentry-crypto/sentry-assets.json").use { readSentryResource(it, 16384) }
    assets = JSONObject(String(manifest, Charsets.UTF_8))
    check(assets.length() in 1..16 && assets.has("index.html"))
  }

  fun response(request: WebResourceRequest): WebResourceResponse {
    synchronized(this) {
      if (retired || activeReads >= 8) return forbidden()
      activeReads += 1
    }
    return try {
      val url = request.url
      check(request.method == "GET" && url.scheme == "https" &&
        "https://${url.encodedAuthority}" == origin && url.query == null && url.fragment == null)
      val name = url.encodedPath?.removePrefix("/") ?: error("invalid")
      check(name.matches(Regex("[A-Za-z0-9_./-]+")) && !name.contains(".."))
      val pin = assets.getJSONObject(name)
      val size = pin.getInt("bytes")
      check(size in 1..16000000)
      val bytes = context.assets.open("pali-sentry-crypto/$name").use { stream ->
        val result = readSentryResource(stream, size)
        check(result.size == size)
        result
      }
      val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
      check(hash == pin.getString("sha256"))
      val workers = if (name == "index.html") "'self'" else "'none'"
      val csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src $workers; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
      WebResourceResponse(pin.getString("mime"), null, 200, "OK", mapOf(
        "Content-Security-Policy" to csp,
        "Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"
      ), ByteArrayInputStream(bytes))
    } catch (_: Exception) {
      // Never return null: WebView's network loader must not handle a miss.
      forbidden()
    } finally {
      val callback = synchronized(this) {
        activeReads -= 1
        if (retired && activeReads == 0) onDrained.also { onDrained = null } else null
      }
      callback?.let { main.post { it() } }
    }
  }

  private fun forbidden() = WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))

  fun retire(callback: () -> Unit) {
    val complete = synchronized(this) {
      if (drainRequested) return
      drainRequested = true
      retired = true
      if (activeReads == 0) true else { onDrained = callback; false }
    }
    if (complete) main.post { callback() }
  }

  @Synchronized fun cancel() {
    retired = true
    onDrained = null
  }
}

class PaliSentryHost internal constructor(private val context: ReactContext) : SharedObject() {
  private val main = Handler(Looper.getMainLooper())
  private val revoked = AtomicBoolean(false)
  private val started = AtomicBoolean(false)
  // All remaining mutable state is confined to the main looper.
  private var view: WebView? = null
  private var resources: SentryResources? = null
  // The peer endpoint belongs to JavaScript after postWebMessage transfers it.
  private var nativePort: WebMessagePort? = null
  private var id = ""
  private var origin = ""
  private var input: String? = null
  private var pending: Promise? = null
  private val disposals = mutableListOf<Promise>()
  private var submitted = false
  private var sdkStarted = false
  private var workerRetired = false
  private var retirementRequested = false
  private var retiring = false
  private var documentRetired = false
  private var readsDrained = false
  private var finished: Boolean? = null
  private var deadline: Runnable? = null
  private var executionFailure: SentryFailure? = null

  private fun validSentryInput(json: String): Boolean = try {
    val envelope = JSONObject(json)
    envelope.keys().asSequence().toSet() == setOf("version", "kind", "job") &&
      envelope.opt("version") is Int && envelope.getInt("version") == 1 && envelope.opt("kind") == "sentry" && envelope.opt("job") is JSONObject
  } catch (_: Exception) { false }

  fun runSentry(job: String, json: String, promise: Promise) {
    val allowed = !revoked.get() && started.compareAndSet(false, true)
    main.post {
      if (!allowed || revoked.get() || context.lifecycleState != LifecycleState.RESUMED ||
          !job.matches(Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")) ||
          json.toByteArray().size > (4194304 + 2000000) || !validSentryInput(json)) {
        promise.reject(SentryException()); close(); return@post
      }
      id = job; origin = "https://$id.pali-sentry-crypto.invalid"; input = json; pending = promise
      try {
        openDocument()
        deadline = Runnable { fail(if (submitted) { if (sdkStarted) SentryFailure.SDK_JOB_TIMEOUT else SentryFailure.JOB_TIMEOUT } else SentryFailure.READINESS_TIMEOUT) }.also { main.postDelayed(it, 120000) }
      } catch (_: Exception) { fail() }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun openDocument() {
    val reader = SentryResources(context, origin)
    resources = reader
    val document = WebView(context)
    view = document
    WebView.setWebContentsDebuggingEnabled(false)
    CookieManager.getInstance().setAcceptThirdPartyCookies(document, false)
    document.settings.apply {
      javaScriptEnabled = true
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      allowFileAccess = false
      allowContentAccess = false
      @Suppress("DEPRECATION") allowFileAccessFromFileURLs = false
      @Suppress("DEPRECATION") allowUniversalAccessFromFileURLs = false
      blockNetworkLoads = true
      blockNetworkImage = true
      domStorageEnabled = false
      databaseEnabled = false
      cacheMode = WebSettings.LOAD_NO_CACHE
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      mediaPlaybackRequiresUserGesture = true
      safeBrowsingEnabled = false
      setGeolocationEnabled(false)
    }
    document.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
      override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
        callback.invoke(origin, false, false)
      }
      override fun onConsoleMessage(message: ConsoleMessage): Boolean = true
      override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
      override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
      override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String, result: JsPromptResult): Boolean { result.cancel(); return true }
    }
    document.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = reader.response(request)
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        // The app initiates the only initial load. All page-initiated navigation is denied.
        if (retiring && request.isForMainFrame && request.url.toString() == "about:blank") return false
        fail(); return true
      }
      override fun onPageFinished(view: WebView, url: String) {
        if (retiring && url == "about:blank") {
          documentRetired = true; finishRetirement(); return
        }
        if (revoked.get() || url != "$origin/index.html" || nativePort != null) return
        var peer: WebMessagePort? = null
        try {
          val channel = view.createWebMessageChannel()
          nativePort = channel[0]
          peer = channel[1]
          channel[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
              if (nativePort !== port || this@PaliSentryHost.view !== view) return
              receive(message.data ?: "")
            }
          }, main)
          view.postWebMessage(WebMessage(id, arrayOf(channel[1])), Uri.parse(origin))
        } catch (_: Exception) {
          // A failed handshake may leave the peer untransferred.
          try { peer?.close() } catch (_: Exception) { /* Already transferred. */ }
          fail()
        }
      }
      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) { fail() }
      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) { fail() }
      override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: android.net.http.SslError) { handler.cancel(); fail() }
      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        pending?.reject(SentryException()); pending = null
        revoked.set(true); requestRetirement(contentProcessTerminated = true); return true
      }
    }
    document.loadUrl("$origin/index.html")
  }

  private fun receive(json: String) {
    try {
      check(finished == null && json.toByteArray().size <= 4194304)
      val value = JSONObject(json)
      check(value.opt("version") is Int && value.getInt("version") == 1 && value.getString("id") == id)
      val type = value.getString("type")
      val keys = value.keys().asSequence().toSet()
      val ready = setOf("version", "id", "type")
      val basic = ready + "kind"
      val domain = value.opt("kind") == "sentry"
      if (type == "disposed" && keys == basic && domain && revoked.get()) {
        workerRetired = true; requestRetirement(); return
      }
      if (revoked.get()) return
      when {
        type == "ready" && keys == ready && !submitted -> {
          submitted = true
          val request = JSONObject().put("id", id).put("type", "startSentry").put("input", checkNotNull(input))
          input = null
          checkNotNull(nativePort).postMessage(WebMessage(request.toString()))
        }
        submitted && domain && type == "sdk-start" && keys == basic && !sdkStarted -> {
          sdkStarted = true
          emit("progress", json)
        }
        submitted && domain && ((type == "success" && keys == basic + "result") || (type == "error" && keys == basic)) -> {
          workerRetired = true; deadline?.let { main.removeCallbacks(it) }
          pending?.resolve(json); pending = null
        }
        else -> fail()
      }
    } catch (_: Exception) { fail() }
  }

  fun close() {
    revoked.set(true)
    main.post { requestRetirement() }
  }

  fun dispose(promise: Promise) {
    close()
    main.post {
      when (finished) {
        true -> promise.resolve(null)
        false -> promise.reject(SentryException(executionFailure))
        null -> disposals.add(promise)
      }
    }
  }

  private fun fail(failure: SentryFailure? = null) {
    executionFailure = failure ?: executionFailure
    pending?.reject(SentryException(executionFailure)); pending = null; input = null
    close()
  }

  private fun requestRetirement(contentProcessTerminated: Boolean = false) {
    if (finished != null) return
    if (retiring) {
      if (contentProcessTerminated) documentRetired = true
      finishRetirement(); return
    }
    pending?.reject(SentryException(executionFailure)); pending = null; input = null
    val document = view
    if (document == null) { finish(true); return }
    if (!retirementRequested) {
      retirementRequested = true
      deadline?.let { main.removeCallbacks(it) }
      deadline = Runnable {
        if (finished == null) { executionFailure = SentryFailure.DISPOSAL_TIMEOUT; finish(false) }
      }.also { main.postDelayed(it, 3000) }
    }
    try {
      if (contentProcessTerminated || !submitted || workerRetired) {
        retiring = true
        documentRetired = contentProcessTerminated
        resources?.retire {
          readsDrained = true
          finishRetirement()
        }
        nativePort?.close(); nativePort = null
        if (!contentProcessTerminated) {
          document.stopLoading(); document.loadUrl("about:blank")
        }
        finishRetirement()
      } else {
        checkNotNull(nativePort).postMessage(WebMessage(JSONObject().put("id", id).put("type", "cancelSentry").toString()))
      }
    } catch (_: Exception) { finish(false) }
  }

  private fun finishRetirement() {
    if (documentRetired && readsDrained) finish(true)
  }

  private fun finish(clean: Boolean) {
    if (finished != null) return
    finished = clean
    deadline?.let { main.removeCallbacks(it) }; deadline = null
    pending?.reject(SentryException(executionFailure)); pending = null; input = null
    resources?.cancel(); resources = null
    var retired = clean
    try { nativePort?.close() } catch (_: Exception) { retired = false }; nativePort = null
    try { view?.stopLoading(); view?.removeAllViews(); view?.destroy() } catch (_: Exception) { retired = false }
    view = null
    finished = retired
    SentryAdmission.release(this, retired)
    disposals.forEach { if (retired) it.resolve(null) else it.reject(SentryException(executionFailure)) }
    disposals.clear()
  }

  override fun sharedObjectDidRelease() { close() }
}

// SQLite acknowledges the durable CAS; no wallet backup contains this database.
private object CompactSlots {
  private fun <T> database(context: Context, key: String, action: (SQLiteDatabase) -> T): T {
    require(key.matches(Regex("((sentry-owner-v1[.](master|leaf)|sys-payment-v1)[.][0-9a-f]{96}|sys-payment-watch-v1[.][0-9a-f]{64})")))
    val file = java.io.File(context.noBackupFilesDir, "pali-sentry-owner-slots-v1.db")
    return SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
      db.execSQL("PRAGMA synchronous=FULL")
      db.execSQL("CREATE TABLE IF NOT EXISTS slots(id TEXT PRIMARY KEY, state TEXT NOT NULL)")
      action(db)
    }
  }
  private fun current(db: SQLiteDatabase, key: String): String? =
    db.rawQuery("SELECT state FROM slots WHERE id=?", arrayOf(key)).use {
      if (it.moveToFirst()) it.getString(0) else null
    }
  fun read(context: Context, key: String) = database(context, key) { db -> current(db, key) }
  fun compare(context: Context, key: String, previous: String?, next: String) = database(context, key) { db ->
    val value = if (key.startsWith("sys-payment-v1.")) {
      "sys-compact-utxo-v1:(pending|reserved|retired):[0-9a-f]{64}/[0-9a-f]{64}:[0-9a-f]{64}:[0-9]{1,10}:5220[0-9a-f]{64}"
    } else if (key.startsWith("sys-payment-watch-v1.")) "unowned|[0-9a-f]{96}:5220[0-9a-f]{64}"
    else "initial|active|retired|used|[0-9a-f]{96}"
    require(next.matches(Regex(value)))
    db.beginTransaction()
    try {
      val matched = current(db, key) == previous
      if (matched) db.execSQL("INSERT OR REPLACE INTO slots(id,state) VALUES(?,?)", arrayOf(key, next))
      db.setTransactionSuccessful()
      matched
    } finally {
      db.endTransaction()
    }
  }
}

class PaliSentryCryptoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaliSentryCrypto")
    AsyncFunction("readCompactSlot") { key: String ->
      CompactSlots.read(requireNotNull(appContext.reactContext), key)
    }
    AsyncFunction("compareCompactSlot") { key: String, previous: String?, next: String ->
      CompactSlots.compare(requireNotNull(appContext.reactContext), key, previous, next)
    }
    AsyncFunction("privateLoopbackPost") { port: Int, nonce: String, auth: String, body: String ->
      check(appContext.reactContext?.packageName == "com.paliwallet.mobile.regtest")
      require(port in 1..65535 && body.toByteArray().size <= 65536)
      require((nonce.isEmpty() && auth.isEmpty()) || listOf(nonce, auth).all { it.matches(Regex("[0-9a-f]{64}")) })
      val conn = java.net.URL("http://127.0.0.1:$port/").openConnection(java.net.Proxy.NO_PROXY) as java.net.HttpURLConnection
      val expiresAt = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(30)
      val deadline = java.util.Timer(true)
      deadline.schedule(object:java.util.TimerTask(){override fun run(){conn.disconnect()}},30000L)
      try {
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 30000
        conn.readTimeout = 30000
        conn.useCaches = false
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.setRequestProperty("Accept-Encoding", "identity")
        if (nonce.isNotEmpty()) {
          conn.setRequestProperty("X-Zks-Nonce", nonce)
          conn.setRequestProperty("X-Zks-Auth", auth)
        }
        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        check(conn.responseCode == 200 && conn.contentLengthLong <= 65536)
        val bytes = java.io.ByteArrayOutputStream()
        conn.inputStream.use { input ->
          val chunk = ByteArray(4096)
          while (true) {
            check(System.nanoTime() - expiresAt < 0)
            val count = input.read(chunk)
            if (count < 0) break
            check(count <= 65536 - bytes.size())
            bytes.write(chunk, 0, count)
          }
        }
        check(System.nanoTime() - expiresAt < 0)
        mapOf("raw" to bytes.toString("UTF-8"), "auth" to (conn.getHeaderField("X-Zks-Auth") ?: ""))
      } finally { deadline.cancel(); conn.disconnect() }
    }
    Function("createHost") {
      try {
        check(Build.VERSION.SDK_INT >= 26)
        SentryAdmission.acquire(checkNotNull(appContext.reactContext as? ReactContext))
      }
      catch (_: Exception) { throw SentryException() }
    }
    OnActivityEntersBackground { SentryAdmission.background() }
    OnActivityEntersForeground { SentryAdmission.resume() }
    OnDestroy { SentryAdmission.background() }
    Class("Host", PaliSentryHost::class) {
      Constructor { throw SentryException() }
      Events("progress")
      Function("close") { host: PaliSentryHost -> host.close() }
      AsyncFunction("runSentry") { host: PaliSentryHost, id: String, input: String, promise: Promise -> host.runSentry(id, input, promise) }
      AsyncFunction("dispose") { host: PaliSentryHost, promise: Promise -> host.dispose(promise) }
    }
  }
}
