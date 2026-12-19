import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Release signing: from android/key.properties (local, not checked in) or from the environment variables
// ORCA_ANDROID_KEYSTORE (path), ORCA_ANDROID_KEYSTORE_PASSWORD, ORCA_ANDROID_KEY_ALIAS and ORCA_ANDROID_KEY_PASSWORD
// (GitHub Actions, see .github/workflows/_mobile.yml). If both are missing, the debug key is used: the APK can be
// installed, but updating over a differently signed version requires an uninstall first.
val keyProperties = Properties().apply {
    val file = rootProject.file("key.properties")
    if (file.exists()) {
        file.inputStream().use { load(it) }
    }
}

fun signingValue(property: String, env: String): String? =
    keyProperties.getProperty(property) ?: System.getenv(env)?.takeIf { it.isNotBlank() }

val releaseStoreFile = signingValue("storeFile", "ORCA_ANDROID_KEYSTORE")

android {
    namespace = "com.helloeme.helloorca"
    // flutter_local_notifications 23 and androidx.core 1.19 need compileSdk 37 or later; Flutter 3.50 defaults to 36.
    // Only the compile SDK changes: targetSdk/minSdk (runtime behaviour, supported devices) stay at Flutter's values.
    compileSdk = maxOf(flutter.compileSdkVersion, 37)
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // flutter_local_notifications needs Java 8+ library desugaring (also for older Android versions).
        isCoreLibraryDesugaringEnabled = true
    }

    defaultConfig {
        applicationId = "com.helloeme.helloorca"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (releaseStoreFile != null) {
            create("release") {
                storeFile = file(releaseStoreFile)
                storePassword = signingValue("storePassword", "ORCA_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "ORCA_ANDROID_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "ORCA_ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            signingConfig =
                if (releaseStoreFile != null) {
                    signingConfigs.getByName("release")
                } else {
                    signingConfigs.getByName("debug")
                }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
}

flutter {
    source = "../.."
}
