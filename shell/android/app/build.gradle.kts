import java.util.Properties

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

// The release key is a credential and is never here: a properties file named by
// BLANK_ANDROID_SIGNING (storeFile, storePassword, keyAlias, keyPassword), by default
// ~/.blank/credentials/android-release.properties.
val releaseSigning: Properties? = (System.getenv("BLANK_ANDROID_SIGNING")?.takeIf { it.isNotBlank() }
  ?: "${System.getProperty("user.home")}/.blank/credentials/android-release.properties")
  ?.let { file(it) }
  ?.takeIf { it.isFile }
  ?.let { f -> Properties().apply { f.inputStream().use { load(it) } } }

android {
  namespace = "computer.blank"
  compileSdk = 36

  defaultConfig {
    applicationId = "computer.blank"
    minSdk = 28
    targetSdk = 36
    // Every build is newer than the last without anyone keeping a number: minutes since 2026, unless one is given.
    versionCode = System.getenv("BLANK_VERSION_CODE")?.toIntOrNull() ?: ((System.currentTimeMillis() - 1767225600000L) / 60_000).toInt()
    versionName = "2.0.$versionCode"
  }

  signingConfigs {
    if (releaseSigning != null) create("release") {
      storeFile = file(releaseSigning.getProperty("storeFile"))
      storePassword = releaseSigning.getProperty("storePassword")
      keyAlias = releaseSigning.getProperty("keyAlias")
      keyPassword = releaseSigning.getProperty("keyPassword")
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      if (releaseSigning != null) signingConfig = signingConfigs.getByName("release")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions { jvmTarget = "17" }
}

dependencies {
  implementation("androidx.appcompat:appcompat:1.7.0")
  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.webkit:webkit:1.12.1")
  // The notification service's one connection to the server.
  implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
