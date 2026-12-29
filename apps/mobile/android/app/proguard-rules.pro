# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Google Tink references compile-time annotation classes not shipped in the APK.
-dontwarn com.google.errorprone.annotations.**
-dontwarn javax.annotation.**

# Keep the app's Capacitor plugin and its @PluginMethod / @ActivityCallback
# entrypoints invoked by reflection, plus the Glance widget classes.
-keep class dev.notesapp.app.PebbleNativePlugin { *; }
-keep class dev.notesapp.app.PebbleGlanceWidgetReceiver { *; }
-keep class dev.notesapp.app.PebbleGlanceWidget { *; }
