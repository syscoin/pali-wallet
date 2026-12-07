package org.syscoin.pali.storage

import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID

class PaliWalletStorageModule : Module() {
  private var protectedCredentials: PaliCredentialOwner? = null
  private fun credentials(): PaliCredentialOwner = protectedCredentials ?: synchronized(this) {
    protectedCredentials ?: PaliCredentialOwner(requireNotNull(appContext.reactContext).applicationContext) { appContext.currentActivity }.also { protectedCredentials = it }
  }

  companion object {
    private val mutex = Any()
    private var lease: String? = null
    private val allowedNames = setOf("wallet.sqlite", "wallet.sqlite-wal", "wallet.sqlite-shm", "wallet.sqlite-journal")
  }

  private fun failure(): Nothing = throw IllegalStateException("STORAGE_UNAVAILABLE")

  private fun directory(): File {
    val context = appContext.reactContext ?: failure()
    val parent = context.noBackupFilesDir.canonicalFile
    val target = File(parent, "PaliWallet")
    if (target.canonicalPath != target.absolutePath) failure()
    return target
  }

  private fun protect(file: File, directory: Boolean) {
    val stat = Os.lstat(file.absolutePath)
    if (directory) {
      if (!OsConstants.S_ISDIR(stat.st_mode)) failure()
    } else if (!OsConstants.S_ISREG(stat.st_mode) || stat.st_size > 64L * 1024 * 1024) failure()
    Os.chmod(file.absolutePath, if (directory) 448 else 384) // 0700 / 0600
    val verified = Os.lstat(file.absolutePath)
    if ((verified.st_mode and 511) != (if (directory) 448 else 384)) failure()
  }

  private fun inspect(token: String): Map<String, Any> {
    if (lease != token) failure()
    val directory = directory()
    protect(directory, true)
    val children = directory.listFiles() ?: failure()
    var present = false
    for (child in children) {
      if (!allowedNames.contains(child.name)) failure()
      protect(child, false)
      if (child.name == "wallet.sqlite") present = true
    }
    if (!present && children.isNotEmpty()) failure()
    return mapOf("token" to token, "directory" to directory.absolutePath, "databaseExists" to present)
  }

  override fun definition() = ModuleDefinition {
    Name("PaliWalletStorage")
    Function("isCredentialPromptActive") { protectedCredentials?.isAuthenticating() == true }
    Function("credentialCapabilities") { binding: String? -> credentials().capabilities(binding) }
    Function("prepareViewAuthorization") { language: String -> PaliCredentialRequest(credentials(), language) }
    Function("prepareCredentialAuthorization") { binding: String, language: String -> PaliCredentialRequest(credentials(), language, binding, authorizationOnly = true) }
    Function("prepareCredentialRead") { binding: String, language: String -> PaliCredentialRequest(credentials(), language, binding) }
    Function("prepareCredentialStage") { binding: String, secret: String, language: String -> PaliCredentialRequest(credentials(), language, binding, secret) }
    AsyncFunction("removeCredential") { binding: String -> credentials().remove(binding) }
    Class("CredentialRequest", PaliCredentialRequest::class) {
      Constructor { throw PaliCredentialFailure("CREDENTIAL_UNAVAILABLE") }
      Function("cancel") { request: PaliCredentialRequest -> request.cancel() }
      AsyncFunction("run") { request: PaliCredentialRequest, promise: Promise -> request.run(promise) }
    }
    AsyncFunction("prepareNotificationStorage") { create: Boolean ->
      PaliNotificationStoragePolicy.prepare(appContext.reactContext ?: failure(), create)
    }
    AsyncFunction("protectNotificationStorage") {
      PaliNotificationStoragePolicy.prepare(appContext.reactContext ?: failure(), false)
      Unit
    }
    OnActivityEntersBackground { protectedCredentials?.background() }
    OnDestroy { protectedCredentials?.close() }

    AsyncFunction("acquire") {
      synchronized(mutex) {
        if (lease != null) failure()
        val token = UUID.randomUUID().toString()
        lease = token
        try {
          val directory = directory()
          if (!directory.exists() && !directory.mkdir()) failure()
          inspect(token)
        } catch (_: Exception) {
          lease = null
          failure()
        }
      }
    }
    AsyncFunction("inspect") { token: String ->
      synchronized(mutex) {
        try { inspect(token) } catch (_: Exception) { failure() }
      }
    }
    AsyncFunction("createDatabase") { token: String ->
      synchronized(mutex) {
        try {
          if (inspect(token)["databaseExists"] != false) failure()
          val target = File(directory(), "wallet.sqlite")
          // O_EXCL ensures this cannot truncate or follow an existing file.
          val descriptor = Os.open(target.absolutePath, OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or OsConstants.O_NOFOLLOW, 384)
          Os.close(descriptor)
          protect(target, false)
        } catch (_: Exception) { failure() }
      }
    }
    AsyncFunction("protect") { token: String ->
      synchronized(mutex) {
        try { inspect(token); Unit } catch (_: Exception) { failure() }
      }
    }
    AsyncFunction("release") { token: String ->
      synchronized(mutex) {
        if (lease != token) failure()
        lease = null
      }
    }
  }
}
