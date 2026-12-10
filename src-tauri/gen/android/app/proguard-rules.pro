# Tauri core & WebView bridge reflection
-keep class app.tauri.** { *; }
-keep interface app.tauri.** { *; }
-keep class * extends app.tauri.plugin.Plugin {
    public <init>(...);
    @app.tauri.annotation.Command <methods>;
}
-keep @app.tauri.annotation.TauriPlugin class * { *; }
-keep @app.tauri.annotation.InvokeArg class * { *; }
-keepclassmembers @app.tauri.annotation.InvokeArg class * {
    <fields>;
    <methods>;
}

# AGMusic Android app & audio plugin classes (Media3, SAF, yt-dlp, WebView login)
-keep class com.agmusic.app.** { *; }
-keep class com.agmusic.audio.** { *; }
-keepclassmembers class com.agmusic.audio.** { *; }

# Embedded youtubedl-android / common / library classes
-keep class com.yausername.youtubedl_android.** { *; }
-keep class com.yausername.youtubedl_common.** { *; }
-dontwarn com.yausername.**
-dontwarn androidx.media3.**

# Apache Commons Compress & IO (used by youtubedl-android ZipUtils via reflection)
-keep class org.apache.commons.compress.** { *; }
-keep class org.apache.commons.io.** { *; }
-dontwarn org.apache.commons.**

# Jackson (used by youtubedl-android via reflection)
-keep class com.fasterxml.jackson.** { *; }
-dontwarn com.fasterxml.jackson.**

# Preserve annotations, generics, and concise stack trace attributes
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable

# ML Kit barcode scanning (tauri-plugin-barcode-scanner) - avoid R8 obfuscation NPE
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_barcode** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_common** { *; }
-keep class app.tauri.barcodescanner.** { *; }
-dontwarn com.google.mlkit.**
