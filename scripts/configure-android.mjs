import fs from 'node:fs';
import path from 'node:path';

const androidRoot = path.resolve('android');
if (!fs.existsSync(androidRoot)) {
  console.error('android/ directory does not exist yet. Run npx cap add android first.');
  process.exit(1);
}

// 1. Configure AndroidManifest.xml (INTERNET, WAKE_LOCK, FOREGROUND_SERVICE_MEDIA_PLAYBACK, cleartext HTTP, SonoraMediaService)
const manifestPath = path.join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const permissions = [
    'android.permission.INTERNET',
    'android.permission.WAKE_LOCK',
    'android.permission.ACCESS_WIFI_STATE',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.BLUETOOTH_CONNECT',
  ];
  for (const perm of permissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        '<application',
        `    <uses-permission android:name="${perm}" />\n\n    <application`,
      );
    }
  }
  if (!manifest.includes('android.permission.BLUETOOTH"')) {
    manifest = manifest.replace(
      '<application',
      `    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />\n\n    <application`,
    );
  }
  // Remove REQUEST_IGNORE_BATTERY_OPTIMIZATIONS if present (avoids Play Protect warnings and respects app close)
  manifest = manifest.replace(
    /\s*<uses-permission android:name="android\.permission\.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"\s*\/>\s*/g,
    '\n',
  );

  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"',
    );
  }

  if (!manifest.includes('SonoraMediaService')) {
    manifest = manifest.replace(
      '</application>',
      `        <service
            android:name=".SonoraMediaService"
            android:enabled="true"
            android:exported="false"
            android:stopWithTask="true"
            android:foregroundServiceType="mediaPlayback" />
    </application>`,
    );
  } else if (manifest.includes('android:stopWithTask="false"')) {
    manifest = manifest.replace(
      'android:stopWithTask="false"',
      'android:stopWithTask="true"',
    );
  } else if (!manifest.includes('android:stopWithTask')) {
    manifest = manifest.replace(
      'android:name=".SonoraMediaService"',
      'android:name=".SonoraMediaService"\n            android:stopWithTask="true"',
    );
  }

  if (!manifest.includes('SonoraBluetoothReceiver')) {
    manifest = manifest.replace(
      '</application>',
      `        <receiver
            android:name=".SonoraBluetoothReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.bluetooth.a2dp.profile.action.CONNECTION_STATE_CHANGED" />
                <action android:name="android.intent.action.MEDIA_BUTTON" />
            </intent-filter>
        </receiver>
    </application>`,
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Updated AndroidManifest.xml');
}

// 2. Copy Sonora icon PNGs into Android launcher mipmap directories & monochrome notification icon
const resDir = path.join(androidRoot, 'app', 'src', 'main', 'res');
const icon512 = path.resolve('public', 'pwa-512x512.png');
const icon192 = path.resolve('public', 'pwa-192x192.png');
const iconRound = fs.existsSync(path.resolve('public', 'pwa-maskable-512x512.png'))
  ? path.resolve('public', 'pwa-maskable-512x512.png')
  : icon512;

if (fs.existsSync(resDir) && fs.existsSync(icon512) && fs.existsSync(icon192)) {
  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  if (fs.existsSync(anydpiDir)) {
    fs.rmSync(anydpiDir, { recursive: true, force: true });
  }
  const mipmaps = [
    ['mipmap-mdpi', icon192, iconRound],
    ['mipmap-hdpi', icon192, iconRound],
    ['mipmap-xhdpi', icon192, iconRound],
    ['mipmap-xxhdpi', icon512, iconRound],
    ['mipmap-xxxhdpi', icon512, iconRound],
  ];
  for (const [folder, squareSrc, roundSrc] of mipmaps) {
    const targetDir = path.join(resDir, folder);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(squareSrc, path.join(targetDir, 'ic_launcher.png'));
    fs.copyFileSync(roundSrc, path.join(targetDir, 'ic_launcher_round.png'));
  }

  const drawableDir = path.join(resDir, 'drawable');
  fs.mkdirSync(drawableDir, { recursive: true });
  const statIconXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24"
    android:tint="#FFFFFF">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M12,3v10.55c-0.59,-0.34 -1.27,-0.55 -2,-0.55 -2.21,0 -4,1.79 -4,4s1.79,4 4,4 4,-1.79 4,-4V7h4V3h-6z" />
</vector>
`;
  fs.writeFileSync(path.join(drawableDir, 'ic_stat_sonora.xml'), statIconXml, 'utf8');
  console.log('Copied Sonora launcher icons and notification drawable');
}

// 3. Configure pure black dark theme & system bars in styles.xml (prevents white bars in light mode / Android 15)
const stylesPath = path.join(resDir, 'values', 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let stylesXml = fs.readFileSync(stylesPath, 'utf8');
  stylesXml = stylesXml
    .replace(/Theme\.AppCompat\.DayNight\.NoActionBar/g, 'Theme.AppCompat.NoActionBar')
    .replace(/Theme\.AppCompat\.Light\.NoActionBar/g, 'Theme.AppCompat.NoActionBar')
    .replace(/Theme\.AppCompat\.Light\.DarkActionBar/g, 'Theme.AppCompat');

  if (!stylesXml.includes('android:windowBackground')) {
    stylesXml = stylesXml.replace(
      '<item name="windowNoTitle">true</item>',
      `<item name="windowNoTitle">true</item>
        <item name="android:windowBackground">#000000</item>
        <item name="android:colorBackground">#000000</item>
        <item name="colorPrimaryDark">#000000</item>
        <item name="android:statusBarColor">#000000</item>
        <item name="android:navigationBarColor">#000000</item>
        <item name="android:windowLightStatusBar">false</item>`,
    );
  } else {
    stylesXml = stylesXml
      .replace(/<item name="android:statusBarColor">[^<]*<\/item>/g, '<item name="android:statusBarColor">#000000</item>')
      .replace(/<item name="android:navigationBarColor">[^<]*<\/item>/g, '<item name="android:navigationBarColor">#000000</item>');
  }

  fs.writeFileSync(stylesPath, stylesXml, 'utf8');
  console.log('Updated Android styles.xml dark theme & black system bar colors');
}

// 4. Configure Media3 ExoPlayer dependencies, consistent signing keystore & auto-incrementing versionCode in android/app/build.gradle
const appBuildGradlePath = path.join(androidRoot, 'app', 'build.gradle');
const keystoreSrc = path.resolve('scripts', 'sonora-debug.keystore');
if (fs.existsSync(appBuildGradlePath)) {
  let gradle = fs.readFileSync(appBuildGradlePath, 'utf8');
  const runNumber = Number.parseInt(process.env.GITHUB_RUN_NUMBER || '1', 10);
  const versionCode = Number.isFinite(runNumber) && runNumber > 0 ? 100 + runNumber : 101;
  const versionName = `1.1.${Number.isFinite(runNumber) && runNumber > 0 ? runNumber : 1}`;

  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

  if (!gradle.includes('androidx.media3:media3-exoplayer')) {
    gradle = gradle.replace(
      'dependencies {',
      `dependencies {
    implementation "androidx.media3:media3-exoplayer:1.5.1"
    implementation "androidx.media3:media3-exoplayer-hls:1.5.1"
    implementation "androidx.media3:media3-exoplayer-dash:1.5.1"
    implementation "androidx.media3:media3-datasource:1.5.1"`,
    );
  }

  if (fs.existsSync(keystoreSrc)) {
    const keystoreDest = path.join(androidRoot, 'app', 'sonora-debug.keystore');
    fs.copyFileSync(keystoreSrc, keystoreDest);
    if (!gradle.includes('signingConfigs {')) {
      gradle = gradle.replace(
        'buildTypes {',
        `signingConfigs {
        debug {
            storeFile file('sonora-debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
            storeType 'PKCS12'
            enableV1Signing true
            enableV2Signing true
            enableV3Signing true
        }
        release {
            storeFile file('sonora-debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
            storeType 'PKCS12'
            enableV1Signing true
            enableV2Signing true
            enableV3Signing true
        }
    }
    buildTypes {`,
      );
    }
    if (!gradle.includes('signingConfig signingConfigs.release')) {
      gradle = gradle.replace(
        /buildTypes\s*\{\s*release\s*\{/,
        `buildTypes {
        release {
            signingConfig signingConfigs.release
            debuggable false
            jniDebuggable false
            shrinkResources false
            crunchPngs false`,
      );
    }
  }

  fs.writeFileSync(appBuildGradlePath, gradle, 'utf8');
  console.log(`Configured build.gradle (Media3 ExoPlayer, versionCode=${versionCode}, V1+V2+V3 signed release APK)`);
}

// 5. Add SonoraMediaService.java (Media3 ExoPlayer + AudioFocus + MediaSession + next-track queue) & MainActivity.java
function walkDir(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkDir(full));
    else out.push(full);
  }
  return out;
}

const javaRoot = path.join(androidRoot, 'app', 'src', 'main', 'java');
const mainActivity = walkDir(javaRoot).find((f) => f.endsWith('MainActivity.java'));
if (mainActivity) {
  const existingCode = fs.readFileSync(mainActivity, 'utf8');
  const pkgMatch = existingCode.match(/^package\s+([^;]+);/m);
  const pkgName = pkgMatch ? pkgMatch[1].trim() : 'com.sonora.music';
  const activityDir = path.dirname(mainActivity);

  const serviceCode = `package ${pkgName};

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import android.util.Base64;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

public class SonoraMediaService extends Service {
    public static final String ACTION_PLAY_URL = "com.sonora.music.action.PLAY_URL";
    public static final String ACTION_PREPARE = "com.sonora.music.action.PREPARE";
    public static final String ACTION_PAUSE = "com.sonora.music.action.PAUSE";
    public static final String ACTION_RESUME = "com.sonora.music.action.RESUME";
    public static final String ACTION_SEEK = "com.sonora.music.action.SEEK";
    public static final String ACTION_SET_VOLUME = "com.sonora.music.action.SET_VOLUME";
    public static final String ACTION_STOP_NATIVE = "com.sonora.music.action.STOP_NATIVE";
    public static final String ACTION_UPDATE = "com.sonora.music.action.UPDATE_MEDIA";
    public static final String ACTION_NOTIF_PREV = "com.sonora.music.action.NOTIF_PREV";
    public static final String ACTION_NOTIF_PLAY_PAUSE = "com.sonora.music.action.NOTIF_PLAY_PAUSE";
    public static final String ACTION_NOTIF_NEXT = "com.sonora.music.action.NOTIF_NEXT";
    public static final String ACTION_AUTO_PREPARE_LAST_TRACK = "com.sonora.music.action.AUTO_PREPARE_LAST_TRACK";

    public static final String EXTRA_URL = "url";
    public static final String EXTRA_UA = "userAgent";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ALBUM = "album";
    public static final String EXTRA_START_SEC = "startSec";
    public static final String EXTRA_VOLUME = "volume";
    public static final String EXTRA_MUTED = "muted";
    public static final String EXTRA_IS_LIVE = "isLive";
    public static final String EXTRA_LOOP = "loop";
    public static final String EXTRA_GENERATION = "generation";
    public static final String EXTRA_SEEK_SEC = "seekSec";

    static final String PREFS_LAST_TRACK = "sonora_last_track";
    private static final String KEY_URL = "url";
    private static final String KEY_UA = "userAgent";
    private static final String KEY_TITLE = "title";
    private static final String KEY_ARTIST = "artist";
    private static final String KEY_ALBUM = "album";
    private static final String KEY_TRACK_ID = "trackId";
    private static final String KEY_DURATION_MS = "durationMs";
    private static final String KEY_POSITION_MS = "positionMs";
    private static final String KEY_IS_LIVE = "isLive";
    private static final String KEY_UPDATED_AT = "updatedAt";

    static final String CHANNEL_ID = "sonora_playback_channel";
    static final int NOTIFICATION_ID = 7401;

    public interface MediaCallback {
        void onMediaEvent(String type, long gen, String extra);
    }

    private static final AtomicLong GEN_COUNTER = new AtomicLong(0L);
    private static volatile WeakReference<MediaCallback> callbackRef = null;
    private static volatile SonoraMediaService activeInstance = null;

    private static volatile boolean activePlaying = false;
    private static volatile boolean nativePlayerActive = false;
    private static volatile boolean nativePrepared = false;
    private static volatile long activeGeneration = 0L;
    private static volatile long endedGeneration = 0L;
    private static volatile long errorGeneration = 0L;
    private static volatile String lastErrorMessage = "";
    private static volatile long cachedDurationMs = 0L;
    private static volatile long cachedPositionMs = 0L;
    private static volatile String autoTrackId = "";
    private static volatile long autoTrackGen = 0L;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private MediaSession mediaSession;
    private ExoPlayer exoPlayer;
    private Bitmap cachedLargeIcon;

    private String currentTitle = "Sonora";
    private String currentArtist = "";
    private String currentAlbum = "";
    private volatile String currentUserAgent = "";
    private volatile String currentPlayUrl = "";
    private float currentVolume = 0.78f;
    private boolean currentMuted = false;
    private boolean currentIsLive = false;
    private boolean currentLoop = false;
    private boolean readyNotifiedForGen = false;
    private boolean autoPreparedSilently = false;

    private static final Handler SERVICE_MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static volatile String queuedNextUrl = "";
    private static volatile String queuedNextUa = "";
    private static volatile String queuedNextTitle = "";
    private static volatile String queuedNextArtist = "";
    private static volatile String queuedNextTrackId = "";
    private static volatile String queuedNextMediaId = "";

    public static long nextGeneration() {
        long g = GEN_COUNTER.incrementAndGet();
        activeGeneration = g;
        endedGeneration = 0L;
        errorGeneration = 0L;
        lastErrorMessage = "";
        cachedDurationMs = 0L;
        cachedPositionMs = 0L;
        nativePrepared = false;
        return g;
    }

    public static void setMediaCallback(MediaCallback cb) {
        callbackRef = cb != null ? new WeakReference<>(cb) : null;
    }

    public static boolean isPlaying() {
        return activePlaying;
    }

    public static void setPlayingFlag(boolean playing) {
        activePlaying = playing;
    }

    public static boolean isNativeActive() {
        return nativePlayerActive;
    }

    public static long getActiveGeneration() {
        return activeGeneration;
    }

    public static long getEndedGeneration() {
        return endedGeneration;
    }

    public static long getErrorGeneration() {
        return errorGeneration;
    }

    public static String getLastErrorMessage() {
        return lastErrorMessage != null ? lastErrorMessage : "";
    }

    public static String getAutoTrackId() {
        return autoTrackId;
    }

    public static long getAutoTrackGen() {
        return autoTrackGen;
    }

    public static void setNextTrackStatic(String url, String title, String artist, String ua, String trackId) {
        queuedNextUrl = url != null ? url.trim() : "";
        queuedNextTitle = title != null ? title.trim() : "";
        queuedNextArtist = artist != null ? artist.trim() : "";
        queuedNextUa = ua != null ? ua.trim() : "";
        queuedNextTrackId = trackId != null ? trackId.trim() : "";
        final SonoraMediaService inst = activeInstance;
        if (inst != null) {
            SERVICE_MAIN_HANDLER.post(inst::syncQueuedNextToExo);
        }
    }

    public static void clearNextTrackStatic() {
        queuedNextUrl = "";
        queuedNextTitle = "";
        queuedNextArtist = "";
        queuedNextUa = "";
        queuedNextTrackId = "";
        queuedNextMediaId = "";
        final SonoraMediaService inst = activeInstance;
        if (inst != null) {
            SERVICE_MAIN_HANDLER.post(inst::trimExtraQueuedItems);
        }
    }

    public static long getDurationMs() {
        SonoraMediaService inst = activeInstance;
        if (inst != null && inst.exoPlayer != null && nativePrepared) {
            try {
                long d = inst.exoPlayer.getDuration();
                if (d != C.TIME_UNSET && d > 0) cachedDurationMs = d;
            } catch (Exception ignored) {
            }
        }
        return cachedDurationMs;
    }

    public static long getPositionMs() {
        SonoraMediaService inst = activeInstance;
        if (inst != null && inst.exoPlayer != null && nativePrepared) {
            try {
                long p = inst.exoPlayer.getCurrentPosition();
                if (p >= 0) cachedPositionMs = p;
            } catch (Exception ignored) {
            }
        }
        return cachedPositionMs;
    }

    public static SonoraMediaService getInstance() {
        return activeInstance;
    }

    public static void saveLastTrackPrefs(
        Context ctx,
        String url,
        String ua,
        String title,
        String artist,
        String album,
        String trackId,
        long durationMs,
        long positionMs,
        boolean isLive
    ) {
        if (ctx == null) return;
        String cleanTitle = title != null ? title.trim() : "";
        String cleanUrl = url != null ? url.trim() : "";
        if (cleanTitle.isEmpty() && cleanUrl.isEmpty()) return;
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
            SharedPreferences.Editor ed = prefs.edit();
            if (!cleanTitle.isEmpty()) ed.putString(KEY_TITLE, cleanTitle);
            if (artist != null) ed.putString(KEY_ARTIST, artist.trim());
            if (album != null) ed.putString(KEY_ALBUM, album.trim());
            if (trackId != null && !trackId.trim().isEmpty()) ed.putString(KEY_TRACK_ID, trackId.trim());
            if (!cleanUrl.isEmpty() && !cleanUrl.startsWith("data:audio/")) {
                ed.putString(KEY_URL, cleanUrl);
                ed.putString(KEY_UA, ua != null ? ua.trim() : "");
            }
            if (durationMs > 0) ed.putLong(KEY_DURATION_MS, durationMs);
            ed.putLong(KEY_POSITION_MS, Math.max(0L, positionMs));
            ed.putBoolean(KEY_IS_LIVE, isLive);
            ed.putLong(KEY_UPDATED_AT, System.currentTimeMillis());
            ed.apply();
        } catch (Exception ignored) {
        }
    }

    public static void updateLastTrackPositionPrefs(Context ctx, long positionMs, long durationMs) {
        if (ctx == null) return;
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
            if (!prefs.contains(KEY_TITLE) && !prefs.contains(KEY_URL)) return;
            SharedPreferences.Editor ed = prefs.edit();
            ed.putLong(KEY_POSITION_MS, Math.max(0L, positionMs));
            if (durationMs > 0) ed.putLong(KEY_DURATION_MS, durationMs);
            ed.putLong(KEY_UPDATED_AT, System.currentTimeMillis());
            ed.apply();
        } catch (Exception ignored) {
        }
    }

    public static boolean hasSavedLastTrack(Context ctx) {
        if (ctx == null) return false;
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
            String t = prefs.getString(KEY_TITLE, "");
            String u = prefs.getString(KEY_URL, "");
            return (t != null && !t.trim().isEmpty()) || (u != null && !u.trim().isEmpty());
        } catch (Exception ignored) {
            return false;
        }
    }

    public static String getSavedLastTitle(Context ctx) {
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
            String t = prefs.getString(KEY_TITLE, "Sonora");
            return (t != null && !t.trim().isEmpty()) ? t.trim() : "Sonora";
        } catch (Exception ignored) {
            return "Sonora";
        }
    }

    public static String getSavedLastArtist(Context ctx) {
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
            String a = prefs.getString(KEY_ARTIST, "");
            return a != null ? a.trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private static void notifyEvent(String type, long gen, String extra) {
        WeakReference<MediaCallback> ref = callbackRef;
        MediaCallback cb = ref != null ? ref.get() : null;
        if (cb != null) {
            cb.onMediaEvent(type, gen, extra);
        }
    }

    private void ensureExoPlayer() {
        if (exoPlayer != null) return;
        DataSource.Factory httpFactory = () -> {
            String ua = currentUserAgent;
            DefaultHttpDataSource.Factory factory = new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(9000)
                .setReadTimeoutMs(15000)
                .setDefaultRequestProperties(Collections.singletonMap("Accept", "*/*"));
            if (ua != null && !ua.trim().isEmpty()) {
                factory.setUserAgent(ua.trim());
            } else {
                factory.setUserAgent("Sonora/1.1 (Linux; Android)");
            }
            return factory.createDataSource();
        };
        DataSource.Factory dataSourceFactory = new DefaultDataSource.Factory(getApplicationContext(), httpFactory);
        DefaultMediaSourceFactory mediaSourceFactory = new DefaultMediaSourceFactory(dataSourceFactory);
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(20000, 90000, 250, 1000)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build();

        exoPlayer = new ExoPlayer.Builder(getApplicationContext())
            .setMediaSourceFactory(mediaSourceFactory)
            .setLoadControl(loadControl)
            .build();

        AudioAttributes audioAttrs = new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build();
        exoPlayer.setAudioAttributes(audioAttrs, true);
        exoPlayer.setHandleAudioBecomingNoisy(true);
        exoPlayer.setWakeMode(C.WAKE_MODE_NETWORK);

        exoPlayer.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (!nativePlayerActive) return;
                final long myGen = activeGeneration;
                if (playbackState == Player.STATE_BUFFERING) {
                    updateMediaSessionState(PlaybackState.STATE_BUFFERING, getPositionMs());
                } else if (playbackState == Player.STATE_READY) {
                    nativePrepared = true;
                    long d = exoPlayer.getDuration();
                    if (d != C.TIME_UNSET && d > 0) {
                        cachedDurationMs = d;
                    }
                    long pos = Math.max(0L, exoPlayer.getCurrentPosition());
                    cachedPositionMs = pos;
                    boolean playingNow = exoPlayer.getPlayWhenReady();
                    activePlaying = playingNow;
                    if (playingNow) {
                        acquireLocks();
                    }
                    updateMediaSessionState(
                        playingNow ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        pos
                    );
                    refreshNotification(playingNow);
                    if (!readyNotifiedForGen) {
                        readyNotifiedForGen = true;
                        double durSec = cachedDurationMs > 0 ? cachedDurationMs / 1000.0 : 0.0;
                        notifyEvent("ready", myGen, String.valueOf(durSec));
                    }
                } else if (playbackState == Player.STATE_ENDED) {
                    if (currentIsLive) {
                        return;
                    }
                    nativePrepared = false;
                    if (queuedNextUrl != null && !queuedNextUrl.isEmpty()) {
                        String nextUrl = queuedNextUrl;
                        String nextUa = queuedNextUa;
                        String nextTitle = queuedNextTitle;
                        String nextArtist = queuedNextArtist;
                        String nextTrackId = queuedNextTrackId;
                        clearNextTrackInternal();

                        long newGen = nextGeneration();
                        autoTrackId = nextTrackId != null ? nextTrackId : "";
                        autoTrackGen = newGen;
                        currentTitle = nextTitle != null && !nextTitle.isEmpty() ? nextTitle : "Sonora";
                        currentArtist = nextArtist != null ? nextArtist : "";
                        currentIsLive = false;
                        activePlaying = true;
                        nativePlayerActive = true;
                        readyNotifiedForGen = false;

                        acquireLocks();
                        promoteForeground(true);
                        updateMediaSessionState(PlaybackState.STATE_BUFFERING, 0L);
                        boolean nextIsLoop = nextUrl.startsWith("data:audio/wav;base64,");
                        playMediaItemOnExo(nextUrl, nextUa, 0.0, false, nextIsLoop, newGen);
                        notifyEvent("next_started", newGen, nextTrackId != null ? nextTrackId : "");
                    } else {
                        if (cachedDurationMs > 0) cachedPositionMs = cachedDurationMs;
                        endedGeneration = myGen;
                        activePlaying = false;
                        updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                        refreshNotification(false);
                        notifyEvent("ended", myGen, null);
                    }
                }
            }

            @Override
            public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                if (!nativePlayerActive) return;
                if (
                    !playWhenReady
                        && (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS
                            || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY)
                ) {
                    if (
                        exoPlayer != null
                            && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS
                            && exoPlayer.getPlaybackSuppressionReason() != Player.PLAYBACK_SUPPRESSION_REASON_NONE
                    ) {
                        // Transient audio focus suppression (e.g., lock sound / notification chime); let ExoPlayer resume
                        return;
                    }
                    activePlaying = false;
                    cachedPositionMs = getPositionMs();
                    updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                    refreshNotification(false);
                    notifyEvent("remote_pause", activeGeneration, null);
                } else if (
                    playWhenReady
                        && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS
                ) {
                    activePlaying = true;
                    acquireLocks();
                    promoteForeground(true);
                    updateMediaSessionState(PlaybackState.STATE_PLAYING, getPositionMs());
                    notifyEvent("remote_play", activeGeneration, null);
                }
            }

            @Override
            public void onMediaItemTransition(MediaItem mediaItem, int reason) {
                if (!nativePlayerActive || mediaItem == null) return;
                if (
                    reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO
                        && queuedNextMediaId != null
                        && !queuedNextMediaId.isEmpty()
                        && queuedNextMediaId.equals(mediaItem.mediaId)
                ) {
                    String nextTitle = queuedNextTitle;
                    String nextArtist = queuedNextArtist;
                    String nextUa = queuedNextUa;
                    String nextTrackId = queuedNextTrackId;
                    clearNextTrackInternalOnlyFields();

                    long newGen = nextGeneration();
                    autoTrackId = nextTrackId != null ? nextTrackId : "";
                    autoTrackGen = newGen;
                    currentTitle = nextTitle != null && !nextTitle.isEmpty() ? nextTitle : "Sonora";
                    currentArtist = nextArtist != null ? nextArtist : "";
                    currentUserAgent = nextUa != null ? nextUa : "";
                    currentIsLive = false;
                    currentLoop = false;
                    activePlaying = true;
                    nativePlayerActive = true;
                    readyNotifiedForGen = false;
                    cachedPositionMs = 0L;
                    if (exoPlayer != null) {
                        long d = exoPlayer.getDuration();
                        if (d != C.TIME_UNSET && d > 0) {
                            cachedDurationMs = d;
                        }
                        try {
                            int idx = exoPlayer.getCurrentMediaItemIndex();
                            if (idx > 0) {
                                exoPlayer.removeMediaItems(0, idx);
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    nativePrepared = true;
                    acquireLocks();
                    promoteForeground(true);
                    updateMediaSessionState(PlaybackState.STATE_PLAYING, 0L);
                    refreshNotification(true);
                    notifyEvent("next_started", newGen, nextTrackId != null ? nextTrackId : "");
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (!nativePlayerActive) return;
                final long myGen = activeGeneration;
                nativePrepared = false;
                nativePlayerActive = false;
                errorGeneration = myGen;
                String msg = error != null ? error.getErrorCodeName() : "exo_error";
                StringBuilder detailSb = new StringBuilder();
                if (error != null) {
                    Throwable cause = error.getCause();
                    int depth = 0;
                    while (cause != null && depth < 3) {
                        if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                            HttpDataSource.InvalidResponseCodeException httpErr =
                                (HttpDataSource.InvalidResponseCodeException) cause;
                            if (detailSb.length() > 0) detailSb.append(" / ");
                            detailSb.append("HTTP ").append(httpErr.responseCode);
                        } else if (cause.getMessage() != null && !cause.getMessage().trim().isEmpty()) {
                            if (detailSb.length() > 0) detailSb.append(" / ");
                            detailSb.append(cause.getMessage().trim());
                        } else {
                            if (detailSb.length() > 0) detailSb.append(" / ");
                            detailSb.append(cause.getClass().getSimpleName());
                        }
                        cause = cause.getCause();
                        depth++;
                    }
                    if (detailSb.length() == 0 && error.getMessage() != null && !error.getMessage().trim().isEmpty()) {
                        detailSb.append(error.getMessage().trim());
                    }
                }
                String hostNote = "";
                try {
                    if (currentPlayUrl != null && currentPlayUrl.startsWith("http")) {
                        String h = Uri.parse(currentPlayUrl).getHost();
                        if (h != null && !h.isEmpty()) hostNote = " [" + h + "]";
                    }
                } catch (Exception ignored) {
                }
                String detailMsg = detailSb.toString();
                lastErrorMessage = (detailMsg.isEmpty() ? msg : (msg + " (" + detailMsg + ")")) + hostNote;
                Log.e("SonoraMedia", "onPlayerError gen=" + myGen + " code=" + lastErrorMessage, error);
                if (autoPreparedSilently && !activePlaying) {
                    autoPreparedSilently = false;
                    updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                    refreshNotification(false);
                    return;
                }
                notifyEvent("error", myGen, "exo_" + lastErrorMessage);
            }
        });
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        try {
            cachedLargeIcon = BitmapFactory.decodeResource(getResources(), getApplicationInfo().icon);
        } catch (Exception ignored) {
        }
        createNotificationChannel();
        initMediaSession();
        ensureExoPlayer();
        acquireLocks();
        // Promote immediately so startForegroundService() never misses the Android 8-15 deadline
        promoteForeground(activePlaying);
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // User closed / swiped Sonora away from Recents: stop audio, remove notification, release locks & stop service
        shutdownAndStopSelf(true);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            if (!activePlaying) {
                shutdownAndStopSelf(true);
                return START_NOT_STICKY;
            }
            promoteForeground(true);
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (action == null) action = ACTION_UPDATE;

        switch (action) {
            case ACTION_PLAY_URL: {
                String url = intent.getStringExtra(EXTRA_URL);
                String ua = intent.getStringExtra(EXTRA_UA);
                String t = intent.getStringExtra(EXTRA_TITLE);
                String a = intent.getStringExtra(EXTRA_ARTIST);
                double startSec = intent.getDoubleExtra(EXTRA_START_SEC, 0.0);
                float vol = intent.getFloatExtra(EXTRA_VOLUME, currentVolume);
                boolean muted = intent.getBooleanExtra(EXTRA_MUTED, currentMuted);
                boolean isLive = intent.getBooleanExtra(EXTRA_IS_LIVE, false);
                boolean loop = intent.getBooleanExtra(EXTRA_LOOP, false);
                long gen = intent.getLongExtra(EXTRA_GENERATION, activeGeneration);
                playUrlInternal(url, ua, t, a, startSec, vol, muted, isLive, loop, gen);
                break;
            }
            case ACTION_PREPARE: {
                String t = intent.getStringExtra(EXTRA_TITLE);
                String a = intent.getStringExtra(EXTRA_ARTIST);
                preparePlayingInternal(t, a);
                break;
            }
            case ACTION_PAUSE: {
                pauseMediaPlayerInternal(false);
                break;
            }
            case ACTION_RESUME: {
                resumeMediaPlayerInternal(false);
                break;
            }
            case ACTION_SEEK: {
                double seekSec = intent.getDoubleExtra(EXTRA_SEEK_SEC, 0.0);
                seekNativeInternal(seekSec);
                break;
            }
            case ACTION_SET_VOLUME: {
                float vol = intent.getFloatExtra(EXTRA_VOLUME, currentVolume);
                boolean muted = intent.getBooleanExtra(EXTRA_MUTED, currentMuted);
                setVolumeInternal(vol, muted);
                break;
            }
            case ACTION_AUTO_PREPARE_LAST_TRACK: {
                autoPrepareLastTrackInternal();
                break;
            }
            case ACTION_STOP_NATIVE: {
                stopNativeAudioInternal();
                break;
            }
            case ACTION_NOTIF_PREV: {
                notifyEvent("remote_prev", activeGeneration, null);
                break;
            }
            case ACTION_NOTIF_NEXT: {
                notifyEvent("remote_next", activeGeneration, null);
                break;
            }
            case ACTION_NOTIF_PLAY_PAUSE: {
                if (activePlaying) {
                    pauseMediaPlayerInternal(true);
                } else {
                    resumeMediaPlayerInternal(true);
                }
                break;
            }
            case ACTION_UPDATE:
            default: {
                String t = intent.getStringExtra(EXTRA_TITLE);
                String a = intent.getStringExtra(EXTRA_ARTIST);
                preparePlayingInternal(t, a);
                break;
            }
        }
        return START_NOT_STICKY;
    }

    public void preparePlayingInternal(String title, String artist) {
        if (title != null && !title.trim().isEmpty()) currentTitle = title.trim();
        if (artist != null) currentArtist = artist.trim();
        activePlaying = true;
        acquireLocks();
        promoteForeground(true);
        updateMediaSessionState(PlaybackState.STATE_BUFFERING, 0L);
    }

    public void playUrlInternal(
        String url,
        String ua,
        String title,
        String artist,
        double startSec,
        float vol,
        boolean muted,
        boolean isLive,
        long gen
    ) {
        boolean autoLoop = url != null && url.trim().startsWith("data:audio/wav;base64,");
        playUrlInternal(url, ua, title, artist, startSec, vol, muted, isLive, autoLoop, gen);
    }

    public void playUrlInternal(
        String url,
        String ua,
        String title,
        String artist,
        double startSec,
        float vol,
        boolean muted,
        boolean isLive,
        boolean loop,
        long gen
    ) {
        if (title != null && !title.trim().isEmpty()) currentTitle = title.trim();
        else currentTitle = "Sonora";
        currentArtist = artist != null ? artist.trim() : "";
        currentVolume = Math.max(0f, Math.min(1f, vol));
        currentMuted = muted;
        currentIsLive = isLive;
        currentLoop = loop;
        activeGeneration = gen;
        activePlaying = true;
        autoPreparedSilently = false;
        nativePlayerActive = true;
        nativePrepared = false;
        readyNotifiedForGen = false;
        cachedDurationMs = 0L;
        cachedPositionMs = isLive ? 0L : Math.max(0L, Math.round(startSec * 1000.0));

        if (!loop && url != null && !url.trim().startsWith("data:audio/")) {
            saveLastTrackPrefs(this, url, ua, currentTitle, currentArtist, currentAlbum, "", cachedDurationMs, cachedPositionMs, isLive);
        }

        acquireLocks();
        promoteForeground(true);
        updateMediaSessionState(PlaybackState.STATE_BUFFERING, cachedPositionMs);
        playMediaItemOnExo(url, ua, startSec, isLive, loop, gen);
    }

    public void autoPrepareLastTrackInternal() {
        if (activePlaying) {
            acquireLocks();
            promoteForeground(true);
            updateMediaSessionState(PlaybackState.STATE_PLAYING, getPositionMs());
            return;
        }
        SharedPreferences prefs = getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
        String savedTitle = prefs.getString(KEY_TITLE, "");
        String savedArtist = prefs.getString(KEY_ARTIST, "");
        String savedAlbum = prefs.getString(KEY_ALBUM, "");
        String savedUrl = prefs.getString(KEY_URL, "");
        String savedUa = prefs.getString(KEY_UA, "");
        long savedDurMs = prefs.getLong(KEY_DURATION_MS, 0L);
        long savedPosMs = prefs.getLong(KEY_POSITION_MS, 0L);
        boolean savedIsLive = prefs.getBoolean(KEY_IS_LIVE, false);

        if ((savedTitle == null || savedTitle.trim().isEmpty()) && (savedUrl == null || savedUrl.trim().isEmpty())) {
            promoteForeground(false);
            return;
        }

        currentTitle = (savedTitle != null && !savedTitle.trim().isEmpty()) ? savedTitle.trim() : "Sonora";
        currentArtist = savedArtist != null ? savedArtist.trim() : "";
        currentAlbum = savedAlbum != null ? savedAlbum.trim() : "";
        currentIsLive = savedIsLive;
        currentLoop = false;
        cachedDurationMs = Math.max(0L, savedDurMs);
        cachedPositionMs = savedIsLive ? 0L : Math.max(0L, savedPosMs);
        activePlaying = false;
        autoPreparedSilently = true;

        promoteForeground(false);
        updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);

        if (savedUrl != null && savedUrl.trim().startsWith("http")) {
            long gen = nextGeneration();
            currentPlayUrl = savedUrl.trim();
            currentUserAgent = savedUa != null ? savedUa.trim() : "";
            nativePlayerActive = true;
            nativePrepared = false;
            readyNotifiedForGen = false;
            double startSec = savedIsLive ? 0.0 : (cachedPositionMs / 1000.0);
            playMediaItemOnExo(currentPlayUrl, currentUserAgent, startSec, savedIsLive, false, gen);
        }
    }

    private void playMediaItemOnExo(
        String url,
        String ua,
        double startSec,
        boolean isLive,
        boolean loop,
        final long myGen
    ) {
        if (url == null || url.trim().isEmpty()) {
            nativePlayerActive = false;
            errorGeneration = myGen;
            lastErrorMessage = "URL vacia";
            notifyEvent("error", myGen, "URL vacia");
            return;
        }
        try {
            ensureExoPlayer();
            currentUserAgent = ua != null ? ua.trim() : "";
            applyVolumeToPlayer();

            String cleanUrl = url.trim();
            currentPlayUrl = cleanUrl;
            String lowerClean = cleanUrl.toLowerCase(Locale.US);
            if (
                lowerClean.startsWith("https://")
                    && (lowerClean.contains("dailymotion.com") || lowerClean.contains("dmcdn.net"))
                    && lowerClean.contains(".m3u8")
            ) {
                prepareDailymotionHlsAsync(cleanUrl, currentUserAgent, startSec, isLive, loop, myGen);
                return;
            }
            Uri itemUri;
            boolean effectiveLoop = loop;
            if (cleanUrl.startsWith("data:audio/wav;base64,")) {
                effectiveLoop = true;
                String b64 = cleanUrl.substring("data:audio/wav;base64,".length());
                byte[] wavBytes = Base64.decode(b64, Base64.DEFAULT);
                File cacheDir = getCacheDir();
                File[] oldFiles = cacheDir.listFiles((dir, name) -> name.startsWith("sonora_synth_loop_") && name.endsWith(".wav"));
                if (oldFiles != null) {
                    for (File old : oldFiles) {
                        old.delete();
                    }
                }
                File wavFile = new File(cacheDir, "sonora_synth_loop_" + myGen + ".wav");
                try (FileOutputStream fos = new FileOutputStream(wavFile)) {
                    fos.write(wavBytes);
                }
                itemUri = Uri.fromFile(wavFile);
            } else {
                itemUri = Uri.parse(cleanUrl);
            }

            currentLoop = effectiveLoop;
            clearNextTrackInternalOnlyFields();
            MediaSource primarySource = buildMediaSourceForUrl(itemUri, cleanUrl, currentUserAgent, "sonora_curr:" + myGen);
            exoPlayer.setRepeatMode((effectiveLoop && !isLive) ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            long initialPosMs = (!isLive && !effectiveLoop && startSec > 0.5)
                ? Math.round(startSec * 1000.0)
                : C.TIME_UNSET;
            exoPlayer.setMediaSource(primarySource, initialPosMs);
            exoPlayer.setPlayWhenReady(activePlaying);
            exoPlayer.prepare();
        } catch (Exception ex) {
            Log.e("SonoraMedia", "playMediaItemOnExo failed: " + ex.getMessage(), ex);
            nativePrepared = false;
            nativePlayerActive = false;
            errorGeneration = myGen;
            lastErrorMessage = ex.getMessage() != null ? ex.getMessage() : "exo_prepare_error";
            notifyEvent("error", myGen, lastErrorMessage);
        }
    }

    private String fetchTextWithRedirects(String urlStr, String ua, String referer) throws Exception {
        String current = urlStr;
        for (int hops = 0; hops < 4; hops++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("User-Agent", ua);
            conn.setRequestProperty("Accept", "*/*");
            if (referer != null && !referer.isEmpty()) {
                conn.setRequestProperty("Referer", referer);
                conn.setRequestProperty("Origin", "https://www.dailymotion.com");
            }
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) throw new Exception("DM_REDIRECT_EMPTY");
                current = new URL(new URL(current), loc).toString().split("#")[0];
                continue;
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new Exception("DM_HTTP_" + code);
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line).append('\\n');
                }
            } finally {
                conn.disconnect();
            }
            return current + "\\n---SONORA_BODY---\\n" + sb.toString();
        }
        throw new Exception("DM_TOO_MANY_REDIRECTS");
    }

    private void prepareDailymotionHlsAsync(
        final String rawUrl,
        final String ua,
        final double startSec,
        final boolean isLive,
        final boolean loop,
        final long myGen
    ) {
        final String effUa = (ua != null && !ua.trim().isEmpty()) ? ua.trim() : "Sonora/1.1 (Linux; Android)";
        new Thread(() -> {
            String targetBaseUrl = rawUrl.split("#")[0];
            String playlistBody = null;
            String errNote = "";
            try {
                String fetched = fetchTextWithRedirects(targetBaseUrl, effUa, "https://www.dailymotion.com/");
                String[] parts = fetched.split("\\n---SONORA_BODY---\\n", 2);
                targetBaseUrl = parts[0];
                playlistBody = parts.length > 1 ? parts[1] : "";

                // If master playlist, follow the best variant stream and strip #cell=...
                if (playlistBody.contains("#EXT-X-STREAM-INF")) {
                    String[] lines = playlistBody.split("\\\\r?\\\\n");
                    long bestBw = -1;
                    String bestVar = null;
                    for (int i = 0; i < lines.length; i++) {
                        String ln = lines[i].trim();
                        if (ln.startsWith("#EXT-X-STREAM-INF:")) {
                            long bw = 0;
                            int idx = ln.toUpperCase(Locale.US).indexOf("BANDWIDTH=");
                            if (idx >= 0) {
                                String rest = ln.substring(idx + 10);
                                int end = 0;
                                while (end < rest.length() && Character.isDigit(rest.charAt(end))) end++;
                                if (end > 0) {
                                    try { bw = Long.parseLong(rest.substring(0, end)); } catch (Exception ignored) {}
                                }
                            }
                            if (i + 1 < lines.length) {
                                String nextLn = lines[i + 1].trim();
                                if (!nextLn.isEmpty() && !nextLn.startsWith("#")) {
                                    String absVar = new URL(new URL(targetBaseUrl), nextLn).toString().split("#")[0];
                                    if (bw >= bestBw) {
                                        bestBw = bw;
                                        bestVar = absVar;
                                    }
                                }
                            }
                        }
                    }
                    if (bestVar != null && !bestVar.isEmpty()) {
                        String varFetched = fetchTextWithRedirects(bestVar, effUa, "https://www.dailymotion.com/");
                        String[] vParts = varFetched.split("\\n---SONORA_BODY---\\n", 2);
                        targetBaseUrl = vParts[0];
                        playlistBody = vParts.length > 1 ? vParts[1] : "";
                    }
                }

                // Rewrite relative segment URLs (e.g., ../../../frag(1)/...ts) into absolute HTTPS URLs
                if (playlistBody != null && playlistBody.contains("#EXTM3U")) {
                    URL base = new URL(targetBaseUrl);
                    StringBuilder out = new StringBuilder();
                    for (String rawLine : playlistBody.split("\\\\r?\\\\n")) {
                        String ln = rawLine.trim();
                        if (ln.isEmpty()) continue;
                        if (ln.startsWith("#")) {
                            out.append(ln).append('\\n');
                        } else {
                            String absSeg = new URL(base, ln).toString().split("#")[0];
                            out.append(absSeg).append('\\n');
                        }
                    }
                    File cacheDir = getCacheDir();
                    File[] oldFiles = cacheDir.listFiles((dir, name) -> name.startsWith("sonora_dm_") && name.endsWith(".m3u8"));
                    if (oldFiles != null) {
                        for (File old : oldFiles) old.delete();
                    }
                    File m3u8File = new File(cacheDir, "sonora_dm_" + myGen + ".m3u8");
                    try (FileOutputStream fos = new FileOutputStream(m3u8File)) {
                        fos.write(out.toString().getBytes(StandardCharsets.UTF_8));
                    }
                    final Uri localPlaylistUri = Uri.fromFile(m3u8File);
                    final String resolvedBase = targetBaseUrl;
                    SERVICE_MAIN_HANDLER.post(() -> {
                        if (activeGeneration != myGen || !nativePlayerActive) return;
                        try {
                            ensureExoPlayer();
                            currentPlayUrl = resolvedBase;
                            currentLoop = loop;
                            clearNextTrackInternalOnlyFields();
                            MediaSource dmSource = buildMediaSourceForUrl(localPlaylistUri, resolvedBase, effUa, "sonora_curr:" + myGen);
                            exoPlayer.setRepeatMode(Player.REPEAT_MODE_OFF);
                            long initialPosMs = (!isLive && startSec > 0.5) ? Math.round(startSec * 1000.0) : C.TIME_UNSET;
                            exoPlayer.setMediaSource(dmSource, initialPosMs);
                            exoPlayer.setPlayWhenReady(activePlaying);
                            exoPlayer.prepare();
                        } catch (Exception ex) {
                            nativePrepared = false;
                            nativePlayerActive = false;
                            errorGeneration = myGen;
                            lastErrorMessage = "DM_EXO_PREPARE (" + (ex.getMessage() != null ? ex.getMessage() : "err") + ")";
                            notifyEvent("error", myGen, "exo_" + lastErrorMessage);
                        }
                    });
                    return;
                }
                errNote = "DM_INVALID_M3U8";
            } catch (Exception ex) {
                errNote = ex.getMessage() != null && !ex.getMessage().trim().isEmpty()
                    ? ex.getMessage().trim()
                    : ex.getClass().getSimpleName();
            }
            final String finalErr = errNote;
            SERVICE_MAIN_HANDLER.post(() -> {
                if (activeGeneration != myGen || !nativePlayerActive) return;
                nativePrepared = false;
                nativePlayerActive = false;
                errorGeneration = myGen;
                lastErrorMessage = "DM_FETCH (" + finalErr + ")";
                notifyEvent("error", myGen, "exo_" + lastErrorMessage);
            });
        }, "sonora-dm-hls").start();
    }

    private MediaSource buildMediaSourceForUrl(Uri itemUri, String rawUrl, String ua, String mediaId) {
        final String effectiveUa = (ua != null && !ua.trim().isEmpty())
            ? ua.trim()
            : "Sonora/1.1 (Linux; Android)";
        final String lowerUrl = rawUrl != null ? rawUrl.toLowerCase(Locale.US) : "";
        final Map<String, String> reqHeaders = new HashMap<>();
        reqHeaders.put("Accept", "*/*");
        if (lowerUrl.contains("odysee.com") || lowerUrl.contains("odycdn.com")) {
            reqHeaders.put("Referer", "https://odysee.com/");
        } else if (lowerUrl.contains("dailymotion.com") || lowerUrl.contains("dmcdn.net")) {
            reqHeaders.put("Referer", "https://www.dailymotion.com/");
            reqHeaders.put("Origin", "https://www.dailymotion.com");
        }
        DataSource.Factory httpFactory = () -> new DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(9000)
            .setReadTimeoutMs(15000)
            .setDefaultRequestProperties(reqHeaders)
            .setUserAgent(effectiveUa)
            .createDataSource();
        DataSource.Factory dataSourceFactory = new DefaultDataSource.Factory(getApplicationContext(), httpFactory);
        DefaultMediaSourceFactory mediaSourceFactory = new DefaultMediaSourceFactory(dataSourceFactory);
        MediaItem.Builder itemBuilder = new MediaItem.Builder().setUri(itemUri).setMediaId(mediaId);
        String lower = rawUrl != null ? rawUrl.toLowerCase(Locale.US) : "";
        if (
            lower.contains(".m3u8")
                || lower.contains("hls_playlist")
                || lower.contains("/manifest/hls")
                || lower.contains("/hls/")
                || ((lower.contains("sndcdn.com") || lower.contains("soundcloud.cloud")) && lower.contains("/playlist"))
        ) {
            itemBuilder.setMimeType(MimeTypes.APPLICATION_M3U8);
        } else if (lower.contains(".mpd") || lower.contains("/manifest/dash")) {
            itemBuilder.setMimeType(MimeTypes.APPLICATION_MPD);
        }
        return mediaSourceFactory.createMediaSource(itemBuilder.build());
    }

    private void clearNextTrackInternalOnlyFields() {
        queuedNextUrl = "";
        queuedNextTitle = "";
        queuedNextArtist = "";
        queuedNextUa = "";
        queuedNextTrackId = "";
        queuedNextMediaId = "";
    }

    private void trimExtraQueuedItems() {
        if (exoPlayer == null) return;
        try {
            int curIdx = Math.max(0, exoPlayer.getCurrentMediaItemIndex());
            if (exoPlayer.getMediaItemCount() > curIdx + 1) {
                exoPlayer.removeMediaItems(curIdx + 1, exoPlayer.getMediaItemCount());
            }
        } catch (Exception ignored) {
        }
    }

    private void syncQueuedNextToExo() {
        if (exoPlayer == null || !nativePlayerActive || currentIsLive || currentLoop) return;
        try {
            trimExtraQueuedItems();
            String nextUrl = queuedNextUrl;
            if (nextUrl == null || nextUrl.isEmpty() || nextUrl.startsWith("data:audio/wav;base64,")) {
                queuedNextMediaId = "";
                return;
            }
            if (exoPlayer.getMediaItemCount() < 1) return;
            String mediaId = "sonora_next:" + (queuedNextTrackId != null ? queuedNextTrackId : "") + ":" + System.currentTimeMillis();
            MediaSource nextSource = buildMediaSourceForUrl(Uri.parse(nextUrl), nextUrl, queuedNextUa, mediaId);
            queuedNextMediaId = mediaId;
            exoPlayer.addMediaSource(nextSource);
        } catch (Exception ignored) {
            queuedNextMediaId = "";
        }
    }

    public void setNextTrackInternal(String url, String title, String artist, String ua, String trackId) {
        setNextTrackStatic(url, title, artist, ua, trackId);
    }

    public void clearNextTrackInternal() {
        clearNextTrackStatic();
    }

    public void pauseMediaPlayerInternal(boolean notifyJs) {
        activePlaying = false;
        if (exoPlayer != null) {
            try {
                long p = exoPlayer.getCurrentPosition();
                if (p >= 0) cachedPositionMs = p;
                exoPlayer.setPlayWhenReady(false);
                exoPlayer.pause();
            } catch (Exception ignored) {
            }
        }
        updateLastTrackPositionPrefs(this, cachedPositionMs, cachedDurationMs);
        updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
        refreshNotification(false);
        if (notifyJs) {
            notifyEvent("remote_pause", activeGeneration, null);
        }
    }

    public void resumeMediaPlayerInternal(boolean notifyJs) {
        activePlaying = true;
        autoPreparedSilently = false;
        acquireLocks();
        promoteForeground(true);
        if (exoPlayer != null && nativePlayerActive) {
            try {
                applyVolumeToPlayer();
                if (exoPlayer.getPlaybackState() == Player.STATE_IDLE) {
                    exoPlayer.prepare();
                }
                exoPlayer.setPlayWhenReady(true);
                exoPlayer.play();
            } catch (Exception ignored) {
            }
        } else if (hasSavedLastTrack(this)) {
            SharedPreferences prefs = getApplicationContext().getSharedPreferences(PREFS_LAST_TRACK, Context.MODE_PRIVATE);
            String savedUrl = prefs.getString(KEY_URL, "");
            if (savedUrl != null && savedUrl.trim().startsWith("http")) {
                String savedUa = prefs.getString(KEY_UA, "");
                String savedTitle = prefs.getString(KEY_TITLE, currentTitle);
                String savedArtist = prefs.getString(KEY_ARTIST, currentArtist);
                String savedAlbum = prefs.getString(KEY_ALBUM, currentAlbum);
                boolean savedIsLive = prefs.getBoolean(KEY_IS_LIVE, false);
                long savedPosMs = prefs.getLong(KEY_POSITION_MS, 0L);
                currentAlbum = savedAlbum != null ? savedAlbum.trim() : "";
                long gen = nextGeneration();
                playUrlInternal(
                    savedUrl.trim(),
                    savedUa != null ? savedUa.trim() : "",
                    savedTitle,
                    savedArtist,
                    savedIsLive ? 0.0 : (Math.max(0L, savedPosMs) / 1000.0),
                    currentVolume,
                    currentMuted,
                    savedIsLive,
                    false,
                    gen
                );
                if (notifyJs) {
                    notifyEvent("remote_play", activeGeneration, null);
                }
                return;
            }
        }
        updateMediaSessionState(PlaybackState.STATE_PLAYING, getPositionMs());
        refreshNotification(true);
        if (notifyJs) {
            notifyEvent("remote_play", activeGeneration, null);
        }
    }

    public void seekNativeInternal(double seconds) {
        long targetMs = Math.max(0L, Math.round(seconds * 1000.0));
        cachedPositionMs = targetMs;
        if (exoPlayer != null && nativePlayerActive) {
            try {
                exoPlayer.seekTo(targetMs);
            } catch (Exception ignored) {
            }
        }
        updateMediaSessionState(
            activePlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
            targetMs
        );
    }

    public void setVolumeInternal(float vol, boolean muted) {
        currentVolume = Math.max(0f, Math.min(1f, vol));
        currentMuted = muted;
        applyVolumeToPlayer();
    }

    public void stopNativeAudioInternal() {
        nativePlayerActive = false;
        nativePrepared = false;
        clearNextTrackInternal();
        if (exoPlayer != null) {
            try {
                exoPlayer.stop();
                exoPlayer.clearMediaItems();
            } catch (Exception ignored) {
            }
        }
    }

    private void applyVolumeToPlayer() {
        if (exoPlayer == null) return;
        float v = currentMuted ? 0f : currentVolume;
        try {
            exoPlayer.setVolume(v);
        } catch (Exception ignored) {
        }
    }

    private void releaseExoPlayer() {
        nativePrepared = false;
        if (exoPlayer != null) {
            try {
                exoPlayer.stop();
                exoPlayer.release();
            } catch (Exception ignored) {
            }
            exoPlayer = null;
        }
    }

    private void promoteForeground(boolean playing) {
        if (mediaSession != null) {
            try {
                mediaSession.setActive(true);
            } catch (Exception ignored) {
            }
        }
        Notification notification = buildNotification(currentTitle, currentArtist, playing);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ex) {
            Log.e("SonoraMedia", "startForeground typed failed, falling back", ex);
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ex2) {
                Log.e("SonoraMedia", "startForeground fallback failed", ex2);
            }
        }
    }

    private void refreshNotification(boolean playing) {
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.notify(NOTIFICATION_ID, buildNotification(currentTitle, currentArtist, playing));
            }
        } catch (Exception ex) {
            Log.e("SonoraMedia", "refreshNotification failed", ex);
        }
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "SonoraMediaSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                resumeMediaPlayerInternal(true);
            }

            @Override
            public void onPause() {
                pauseMediaPlayerInternal(true);
            }

            @Override
            public void onStop() {
                shutdownAndStopSelf(true);
            }

            @Override
            public void onSkipToNext() {
                notifyEvent("remote_next", activeGeneration, null);
            }

            @Override
            public void onSkipToPrevious() {
                notifyEvent("remote_prev", activeGeneration, null);
            }

            @Override
            public void onSeekTo(long posMs) {
                double sec = Math.max(0.0, posMs / 1000.0);
                seekNativeInternal(sec);
                notifyEvent("remote_seek", activeGeneration, String.valueOf(sec));
            }
        });
        mediaSession.setActive(true);
    }

    private void updateMediaSessionState(int state, long posMs) {
        if (mediaSession == null) return;
        try {
            MediaMetadata.Builder meta = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist);
            if (currentAlbum != null && !currentAlbum.isEmpty()) {
                meta.putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum);
            }
            if (cachedDurationMs > 0) {
                meta.putLong(MediaMetadata.METADATA_KEY_DURATION, cachedDurationMs);
            }
            mediaSession.setMetadata(meta.build());

            long actions = PlaybackState.ACTION_PLAY
                | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT
                | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_SEEK_TO
                | PlaybackState.ACTION_STOP;
            PlaybackState pb = new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, Math.max(0L, posMs), state == PlaybackState.STATE_PLAYING ? 1.0f : 0.0f)
                .build();
            mediaSession.setPlaybackState(pb);
        } catch (Exception ignored) {
        }
    }

    private void shutdownAndStopSelf(boolean callStopSelf) {
        if (exoPlayer != null && nativePrepared) {
            try {
                long p = exoPlayer.getCurrentPosition();
                if (p >= 0) cachedPositionMs = p;
            } catch (Exception ignored) {
            }
        }
        updateLastTrackPositionPrefs(this, cachedPositionMs, cachedDurationMs);
        activePlaying = false;
        autoPreparedSilently = false;
        nativePlayerActive = false;
        nativePrepared = false;
        clearNextTrackInternal();
        releaseExoPlayer();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) {
            }
            mediaSession = null;
        }
        releaseLocks();
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.cancel(NOTIFICATION_ID);
            }
        } catch (Exception ignored) {
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }
        if (callStopSelf) {
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        activeInstance = null;
        shutdownAndStopSelf(false);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sonora::PlaybackWakeLock");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Exception ignored) {
        }
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null && (wifiLock == null || !wifiLock.isHeld())) {
                int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wm.createWifiLock(mode, "Sonora::PlaybackWifiLock");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Reproduccion de Sonora",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Mantiene la musica reproduciendose en segundo plano");
                channel.setShowBadge(false);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                manager.createNotificationChannel(channel);
            }
        }
    }

    private PendingIntent serviceActionIntent(String action, int reqCode) {
        Intent i = new Intent(this, SonoraMediaService.class);
        i.setAction(action);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, reqCode, i, piFlags);
    }

    private Notification buildNotification(String title, String artist, boolean playing) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        int smallIconRes = getResources().getIdentifier("ic_stat_sonora", "drawable", getPackageName());
        if (smallIconRes == 0) {
            smallIconRes = getApplicationInfo().icon;
        }
        builder
            .setContentTitle(title != null && !title.isEmpty() ? title : "Sonora")
            .setContentText(artist != null && !artist.isEmpty() ? artist : "Sonora")
            .setSmallIcon(smallIconRes)
            .setContentIntent(contentIntent)
            .setOngoing(playing)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setVisibility(Notification.VISIBILITY_PUBLIC);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }

        if (cachedLargeIcon != null) {
            builder.setLargeIcon(cachedLargeIcon);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            builder.addAction(
                new Notification.Action.Builder(
                    Icon.createWithResource(this, android.R.drawable.ic_media_previous),
                    "Anterior",
                    serviceActionIntent(ACTION_NOTIF_PREV, 101)
                ).build()
            );
            builder.addAction(
                new Notification.Action.Builder(
                    Icon.createWithResource(
                        this,
                        playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play
                    ),
                    playing ? "Pausar" : "Reproducir",
                    serviceActionIntent(ACTION_NOTIF_PLAY_PAUSE, 102)
                ).build()
            );
            builder.addAction(
                new Notification.Action.Builder(
                    Icon.createWithResource(this, android.R.drawable.ic_media_next),
                    "Siguiente",
                    serviceActionIntent(ACTION_NOTIF_NEXT, 103)
                ).build()
            );
        }

        if (mediaSession != null) {
            builder.setStyle(
                new Notification.MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );
        }

        return builder.build();
    }
}
`;
  fs.writeFileSync(path.join(activityDir, 'SonoraMediaService.java'), serviceCode, 'utf8');

  const pluginCode = `package ${pkgName};

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

@CapacitorPlugin(name = "SonoraMedia")
public class SonoraMediaPlugin extends Plugin implements SonoraMediaService.MediaCallback {
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private boolean interfaceAdded = false;

    @Override
    public void load() {
        super.load();
        SonoraMediaService.setMediaCallback(this);
        attachJavascriptInterface();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        SonoraMediaService.setMediaCallback(this);
        attachJavascriptInterface();
    }

    private void attachJavascriptInterface() {
        if (interfaceAdded || this.bridge == null || this.bridge.getWebView() == null) return;
        WebView webView = this.bridge.getWebView();
        webView.addJavascriptInterface(new SonoraNativeMediaBridge(), "SonoraNativeMedia");
        interfaceAdded = true;
    }

    private void runOnUi(Runnable action) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action.run();
        } else {
            MAIN_HANDLER.post(action);
        }
    }

    private Context resolveContext() {
        Activity activity = getActivity();
        if (activity != null) return activity.getApplicationContext();
        Context ctx = getContext();
        return ctx != null ? ctx.getApplicationContext() : null;
    }

    private void startForegroundServiceSafe(Context ctx, Intent intent) {
        try {
            ContextCompat.startForegroundService(ctx, intent);
        } catch (Exception ex) {
            Log.e("SonoraMedia", "startForegroundService failed", ex);
            try {
                ctx.startService(intent);
            } catch (Exception ex2) {
                Log.e("SonoraMedia", "startService fallback failed", ex2);
            }
        }
    }

    private long startOrPlayUrl(
        String url,
        String title,
        String artist,
        String userAgent,
        double startSec,
        float volume,
        boolean muted,
        boolean isLive,
        boolean loop
    ) {
        final long gen = SonoraMediaService.nextGeneration();
        SonoraMediaService.setPlayingFlag(true);
        final boolean effectiveLoop = loop || (url != null && url.trim().startsWith("data:audio/wav;base64,"));
        runOnUi(() -> {
            Context ctx = resolveContext();
            if (ctx == null) return;
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.playUrlInternal(url, userAgent, title, artist, startSec, volume, muted, isLive, effectiveLoop, gen);
            } else {
                Intent intent = new Intent(ctx, SonoraMediaService.class);
                intent.setAction(SonoraMediaService.ACTION_PLAY_URL);
                intent.putExtra(SonoraMediaService.EXTRA_URL, url != null ? url : "");
                intent.putExtra(SonoraMediaService.EXTRA_TITLE, title != null ? title : "Sonora");
                intent.putExtra(SonoraMediaService.EXTRA_ARTIST, artist != null ? artist : "");
                intent.putExtra(SonoraMediaService.EXTRA_UA, userAgent != null ? userAgent : "");
                intent.putExtra(SonoraMediaService.EXTRA_START_SEC, startSec);
                intent.putExtra(SonoraMediaService.EXTRA_VOLUME, volume);
                intent.putExtra(SonoraMediaService.EXTRA_MUTED, muted);
                intent.putExtra(SonoraMediaService.EXTRA_IS_LIVE, isLive);
                intent.putExtra(SonoraMediaService.EXTRA_LOOP, effectiveLoop);
                intent.putExtra(SonoraMediaService.EXTRA_GENERATION, gen);
                startForegroundServiceSafe(ctx, intent);
            }
        });
        return gen;
    }

    private void startOrPrepare(String title, String artist) {
        SonoraMediaService.setPlayingFlag(true);
        runOnUi(() -> {
            Context ctx = resolveContext();
            if (ctx == null) return;
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.preparePlayingInternal(title, artist);
            } else {
                Intent intent = new Intent(ctx, SonoraMediaService.class);
                intent.setAction(SonoraMediaService.ACTION_PREPARE);
                intent.putExtra(SonoraMediaService.EXTRA_TITLE, title != null ? title : "Sonora");
                intent.putExtra(SonoraMediaService.EXTRA_ARTIST, artist != null ? artist : "");
                startForegroundServiceSafe(ctx, intent);
            }
        });
    }

    private void pausePlaybackInternal() {
        runOnUi(() -> {
            Context ctx = resolveContext();
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.pauseMediaPlayerInternal(false);
            } else if (ctx != null) {
                Intent intent = new Intent(ctx, SonoraMediaService.class);
                intent.setAction(SonoraMediaService.ACTION_PAUSE);
                try {
                    ctx.startService(intent);
                } catch (Exception ignored) {
                }
            }
        });
    }

    private void resumePlaybackInternal() {
        runOnUi(() -> {
            Context ctx = resolveContext();
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.resumeMediaPlayerInternal(false);
            } else if (ctx != null) {
                Intent intent = new Intent(ctx, SonoraMediaService.class);
                intent.setAction(SonoraMediaService.ACTION_RESUME);
                startForegroundServiceSafe(ctx, intent);
            }
        });
    }

    private JSObject buildStateObject() {
        JSObject obj = new JSObject();
        obj.put("nativeActive", SonoraMediaService.isNativeActive());
        obj.put("playing", SonoraMediaService.isPlaying());
        obj.put("generation", SonoraMediaService.getActiveGeneration());
        obj.put("endedGen", SonoraMediaService.getEndedGeneration());
        obj.put("errorGen", SonoraMediaService.getErrorGeneration());
        obj.put("errorMsg", SonoraMediaService.getLastErrorMessage());
        obj.put("positionSec", SonoraMediaService.getPositionMs() / 1000.0);
        obj.put("durationSec", SonoraMediaService.getDurationMs() / 1000.0);
        obj.put("autoTrackId", SonoraMediaService.getAutoTrackId());
        obj.put("autoTrackGen", SonoraMediaService.getAutoTrackGen());
        return obj;
    }

    @PluginMethod
    public void playUrl(PluginCall call) {
        String url = call.getString("url", "");
        String title = call.getString("title", "Sonora");
        String artist = call.getString("artist", "");
        String userAgent = call.getString("userAgent", "");
        Double startSecBox = call.getDouble("startSec", 0.0);
        Float volumeBox = call.getFloat("volume", 0.78f);
        double startSec = startSecBox != null ? startSecBox : 0.0;
        float volume = volumeBox != null ? volumeBox : 0.78f;
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        boolean isLive = Boolean.TRUE.equals(call.getBoolean("isLive", false));
        boolean loop = Boolean.TRUE.equals(call.getBoolean("loop", false));
        long gen = startOrPlayUrl(url, title, artist, userAgent, startSec, volume, muted, isLive, loop);
        JSObject ret = new JSObject();
        ret.put("generation", gen);
        call.resolve(ret);
    }

    @PluginMethod
    public void preparePlaying(PluginCall call) {
        startOrPrepare(call.getString("title", "Sonora"), call.getString("artist", ""));
        call.resolve();
    }

    @PluginMethod
    public void setNextTrack(PluginCall call) {
        SonoraMediaService.setNextTrackStatic(
            call.getString("url", ""),
            call.getString("title", "Sonora"),
            call.getString("artist", ""),
            call.getString("userAgent", ""),
            call.getString("trackId", "")
        );
        call.resolve();
    }

    @PluginMethod
    public void clearNextTrack(PluginCall call) {
        SonoraMediaService.clearNextTrackStatic();
        call.resolve();
    }

    @PluginMethod
    public void pausePlayback(PluginCall call) {
        pausePlaybackInternal();
        call.resolve();
    }

    @PluginMethod
    public void resumePlayback(PluginCall call) {
        resumePlaybackInternal();
        call.resolve();
    }

    @PluginMethod
    public void seekTo(PluginCall call) {
        Double secondsBox = call.getDouble("seconds", 0.0);
        final double seconds = secondsBox != null ? secondsBox : 0.0;
        runOnUi(() -> {
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.seekNativeInternal(seconds);
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        Float volumeBox = call.getFloat("volume", 0.78f);
        final float volume = volumeBox != null ? volumeBox : 0.78f;
        final boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        runOnUi(() -> {
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.setVolumeInternal(volume, muted);
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void stopNativeAudio(PluginCall call) {
        runOnUi(() -> {
            SonoraMediaService inst = SonoraMediaService.getInstance();
            if (inst != null) {
                inst.stopNativeAudioInternal();
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(buildStateObject());
    }

    @PluginMethod
    public void saveLastTrack(PluginCall call) {
        Context ctx = resolveContext();
        if (ctx != null) {
            String url = call.getString("url", "");
            String ua = call.getString("userAgent", "");
            String title = call.getString("title", "");
            String artist = call.getString("artist", "");
            String album = call.getString("album", "");
            String trackId = call.getString("trackId", "");
            Double durBox = call.getDouble("durationSec", 0.0);
            Double posBox = call.getDouble("positionSec", 0.0);
            boolean isLive = Boolean.TRUE.equals(call.getBoolean("isLive", false));
            long durMs = durBox != null && durBox > 0 ? Math.round(durBox * 1000.0) : 0L;
            long posMs = posBox != null && posBox > 0 ? Math.round(posBox * 1000.0) : 0L;
            SonoraMediaService.saveLastTrackPrefs(ctx, url, ua, title, artist, album, trackId, durMs, posMs, isLive);
        }
        call.resolve();
    }

    @PluginMethod
    public void setPlaybackState(PluginCall call) {
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        String title = call.getString("title", "Sonora");
        String artist = call.getString("artist", "");
        SonoraMediaService.setPlayingFlag(playing);
        if (playing) {
            startOrPrepare(title, artist);
        } else {
            pausePlaybackInternal();
        }
        call.resolve();
    }

    @Override
    public void onMediaEvent(final String type, final long gen, final String extra) {
        final JSObject payload = new JSObject();
        payload.put("type", type != null ? type : "");
        payload.put("gen", gen);
        payload.put("extra", extra);

        runOnUi(() -> {
            notifyListeners("mediaEvent", payload);
            if (this.bridge != null && this.bridge.getWebView() != null) {
                WebView webView = this.bridge.getWebView();
                webView.onResume();
                webView.resumeTimers();
                String js = "window.dispatchEvent(new CustomEvent('sonora-native-media',{detail:{type:"
                    + JSONObject.quote(type != null ? type : "")
                    + ",gen:"
                    + gen
                    + ",extra:"
                    + (extra != null ? JSONObject.quote(extra) : "null")
                    + "}}));";
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private class SonoraNativeMediaBridge {
        @JavascriptInterface
        public long playUrl(
            String url,
            String title,
            String artist,
            String userAgent,
            double startSec,
            float volume,
            boolean muted,
            boolean isLive
        ) {
            boolean autoLoop = url != null && url.trim().startsWith("data:audio/wav;base64,");
            return startOrPlayUrl(url, title, artist, userAgent, startSec, volume, muted, isLive, autoLoop);
        }

        @JavascriptInterface
        public void preparePlaying(String title, String artist) {
            startOrPrepare(title, artist);
        }

        @JavascriptInterface
        public void setNextTrack(String url, String title, String artist, String userAgent, String trackId) {
            SonoraMediaService.setNextTrackStatic(url, title, artist, userAgent, trackId);
        }

        @JavascriptInterface
        public void clearNextTrack() {
            SonoraMediaService.clearNextTrackStatic();
        }

        @JavascriptInterface
        public void pausePlayback() {
            pausePlaybackInternal();
        }

        @JavascriptInterface
        public void resumePlayback() {
            resumePlaybackInternal();
        }

        @JavascriptInterface
        public void seekTo(double seconds) {
            runOnUi(() -> {
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null) {
                    inst.seekNativeInternal(seconds);
                }
            });
        }

        @JavascriptInterface
        public void setVolume(float volume, boolean muted) {
            runOnUi(() -> {
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null) {
                    inst.setVolumeInternal(volume, muted);
                }
            });
        }

        @JavascriptInterface
        public void stopNativeAudio() {
            runOnUi(() -> {
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null) {
                    inst.stopNativeAudioInternal();
                }
            });
        }

        @JavascriptInterface
        public String getState() {
            try {
                return buildStateObject().toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void saveLastTrack(
            String url,
            String userAgent,
            String title,
            String artist,
            String album,
            String trackId,
            double durationSec,
            double positionSec,
            boolean isLive
        ) {
            Context ctx = resolveContext();
            if (ctx != null) {
                long durMs = durationSec > 0 ? Math.round(durationSec * 1000.0) : 0L;
                long posMs = positionSec > 0 ? Math.round(positionSec * 1000.0) : 0L;
                SonoraMediaService.saveLastTrackPrefs(ctx, url, userAgent, title, artist, album, trackId, durMs, posMs, isLive);
            }
        }

        @JavascriptInterface
        public void setPlaybackState(boolean playing, String title, String artist) {
            SonoraMediaService.setPlayingFlag(playing);
            if (playing) {
                startOrPrepare(title, artist);
            } else {
                pausePlaybackInternal();
            }
        }
    }
}
`;
  fs.writeFileSync(path.join(activityDir, 'SonoraMediaPlugin.java'), pluginCode, 'utf8');

  const mainActivityCode = `package ${pkgName};

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean notificationRequested = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SonoraMediaPlugin.class);
        super.onCreate(savedInstanceState);
        this.keepRunning = true;
        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        applyBlackSystemBars();

        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot != null) {
            contentRoot.setBackgroundColor(Color.BLACK);
            if (contentRoot.getParent() instanceof View) {
                ((View) contentRoot.getParent()).setBackgroundColor(Color.BLACK);
            }
            ViewCompat.setOnApplyWindowInsetsListener(contentRoot, (view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                view.setBackgroundColor(Color.BLACK);
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentRoot);
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.setBackgroundColor(Color.BLACK);
            webView.getSettings().setJavaScriptEnabled(true);
            webView.getSettings().setDomStorageEnabled(true);
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
            webView.postDelayed(this::ensureNotificationPermission, 450);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applyBlackSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyBlackSystemBars();
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        keepAudioAliveIfPlaying();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepAudioAliveIfPlaying();
    }

    @Override
    public void onDestroy() {
        if (isFinishing() && !isChangingConfigurations()) {
            SonoraMediaService.setPlayingFlag(false);
            try {
                stopService(new Intent(this, SonoraMediaService.class));
            } catch (Exception ignored) {
            }
            if (this.bridge != null && this.bridge.getWebView() != null) {
                try {
                    WebView webView = this.bridge.getWebView();
                    webView.onPause();
                    webView.pauseTimers();
                } catch (Exception ignored) {
                }
            }
        }
        super.onDestroy();
    }

    private void applyBlackSystemBars() {
        Window window = getWindow();
        if (window == null) return;
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.clearFlags(
            WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS
                | WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION
        );
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setBackgroundDrawable(new ColorDrawable(Color.BLACK));
        window.getDecorView().setBackgroundColor(Color.BLACK);
        window.setStatusBarColor(Color.BLACK);
        window.setNavigationBarColor(Color.BLACK);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
            window,
            window.getDecorView()
        );
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }
        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot != null) {
            contentRoot.setBackgroundColor(Color.BLACK);
            if (contentRoot.getParent() instanceof View) {
                ((View) contentRoot.getParent()).setBackgroundColor(Color.BLACK);
            }
        }
    }

    private void keepAudioAliveIfPlaying() {
        if (
            (SonoraMediaService.isPlaying() || SonoraMediaService.isNativeActive())
                && this.bridge != null
                && this.bridge.getWebView() != null
        ) {
            WebView webView = this.bridge.getWebView();
            webView.onResume();
            webView.resumeTimers();
        }
    }

    private void ensureNotificationPermission() {
        java.util.List<String> needed = new java.util.ArrayList<>();
        if (
            Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.BLUETOOTH_CONNECT
                ) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        if (!notificationRequested && !needed.isEmpty()) {
            notificationRequested = true;
            ActivityCompat.requestPermissions(
                MainActivity.this,
                needed.toArray(new String[0]),
                901
            );
        }
    }
}
`;
  fs.writeFileSync(mainActivity, mainActivityCode, 'utf8');

  const bluetoothReceiverCode = `package ${pkgName};

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.bluetooth.BluetoothA2dp;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothProfile;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;
import android.view.KeyEvent;
import androidx.core.content.ContextCompat;

public class SonoraBluetoothReceiver extends BroadcastReceiver {
    private static final String TAG = "SonoraBT";

    private boolean isMediaAudioDevice(Context context, BluetoothDevice device) {
        if (device == null) return true;
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                    != PackageManager.PERMISSION_GRANTED
        ) {
            return true;
        }
        try {
            BluetoothClass btClass = device.getBluetoothClass();
            if (btClass == null) return true;
            int devClass = btClass.getDeviceClass();
            int major = btClass.getMajorDeviceClass();
            if (devClass == BluetoothClass.Device.AUDIO_VIDEO_CAR_AUDIO) {
                return true;
            }
            if (
                major == BluetoothClass.Device.Major.WEARABLE
                    || major == BluetoothClass.Device.Major.COMPUTER
                    || major == BluetoothClass.Device.Major.PHONE
                    || major == BluetoothClass.Device.Major.PERIPHERAL
                    || major == BluetoothClass.Device.Major.IMAGING
                    || major == BluetoothClass.Device.Major.HEALTH
                    || major == BluetoothClass.Device.Major.TOY
            ) {
                return false;
            }
            return major == BluetoothClass.Device.Major.AUDIO_VIDEO
                || major == BluetoothClass.Device.Major.UNCATEGORIZED
                || major == BluetoothClass.Device.Major.MISC;
        } catch (Exception ignored) {
            return true;
        }
    }

    private void showReadyNotificationFallback(Context context) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (manager.getNotificationChannel(SonoraMediaService.CHANNEL_ID) == null) {
                    NotificationChannel channel = new NotificationChannel(
                        SonoraMediaService.CHANNEL_ID,
                        "Reproduccion de Sonora",
                        NotificationManager.IMPORTANCE_LOW
                    );
                    channel.setDescription("Mantiene la musica lista al conectar el coche");
                    channel.setShowBadge(false);
                    channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    manager.createNotificationChannel(channel);
                }
            }
            Intent launchIntent = new Intent(context, MainActivity.class);
            launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent contentIntent = PendingIntent.getActivity(context, 201, launchIntent, piFlags);

            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, SonoraMediaService.CHANNEL_ID)
                : new Notification.Builder(context);
            int smallIconRes = context.getResources().getIdentifier("ic_stat_sonora", "drawable", context.getPackageName());
            if (smallIconRes == 0) {
                smallIconRes = context.getApplicationInfo().icon;
            }
            String title = SonoraMediaService.getSavedLastTitle(context);
            String artist = SonoraMediaService.getSavedLastArtist(context);
            builder
                .setContentTitle(title)
                .setContentText(artist.isEmpty() ? "Listo para reproducir en el coche" : artist)
                .setSmallIcon(smallIconRes)
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setVisibility(Notification.VISIBILITY_PUBLIC);
            manager.notify(SonoraMediaService.NOTIFICATION_ID, builder.build());
        } catch (Exception ex) {
            Log.w(TAG, "showReadyNotificationFallback failed", ex);
        }
    }

    private void startServiceActionSafe(Context context, String action) {
        Intent serviceIntent = new Intent(context, SonoraMediaService.class);
        serviceIntent.setAction(action);
        try {
            ContextCompat.startForegroundService(context, serviceIntent);
        } catch (Exception ex) {
            Log.w(TAG, "startForegroundService blocked from background, posting ready notification", ex);
            showReadyNotificationFallback(context);
        }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (action == null) return;

        if (BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED.equals(action)) {
            int state = intent.getIntExtra(BluetoothProfile.EXTRA_STATE, BluetoothProfile.STATE_DISCONNECTED);
            if (state != BluetoothProfile.STATE_CONNECTED) return;

            BluetoothDevice device = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice.class)
                : intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            if (!isMediaAudioDevice(context, device)) return;
            if (!SonoraMediaService.hasSavedLastTrack(context)) return;

            startServiceActionSafe(context, SonoraMediaService.ACTION_AUTO_PREPARE_LAST_TRACK);
            return;
        }

        if (Intent.ACTION_MEDIA_BUTTON.equals(action)) {
            KeyEvent ev = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent.class)
                : intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
            if (ev == null || ev.getAction() != KeyEvent.ACTION_DOWN) return;
            int code = ev.getKeyCode();
            if (
                (code == KeyEvent.KEYCODE_MEDIA_PLAY || code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
                    && SonoraMediaService.hasSavedLastTrack(context)
                    && !SonoraMediaService.isPlaying()
            ) {
                startServiceActionSafe(context, SonoraMediaService.ACTION_RESUME);
            }
        }
    }
}
`;
  fs.writeFileSync(path.join(activityDir, 'SonoraBluetoothReceiver.java'), bluetoothReceiverCode, 'utf8');
  console.log('Configured MainActivity.java, SonoraMediaPlugin.java, SonoraMediaService.java (Media3 ExoPlayer), and SonoraBluetoothReceiver.java (Bluetooth A2DP auto-prepare)');
}

