pluginManagement {
    val flutterSdkPath =
        run {
            val properties = java.util.Properties()
            file("local.properties").inputStream().use { properties.load(it) }
            val flutterSdkPath = properties.getProperty("flutter.sdk")
            require(flutterSdkPath != null) { "flutter.sdk not set in local.properties" }
            flutterSdkPath
        }

    includeBuild("$flutterSdkPath/packages/flutter_tools/gradle")

    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

// AGP 8 and Kotlin 2.1, not the AGP 9 / Kotlin 2.3 Flutter 3.44's template
// writes: flutter_inappwebview (proguard-android.txt) and jni (a kotlin {}
// block) do not build with AGP 9. Gradle stays at 8.14 with it
// (gradle/wrapper/gradle-wrapper.properties), which needs a JDK of 17 to 21.
plugins {
    id("dev.flutter.flutter-plugin-loader") version "1.0.0"
    id("com.android.application") version "8.11.1" apply false
    id("org.jetbrains.kotlin.android") version "2.1.20" apply false
}

include(":app")
