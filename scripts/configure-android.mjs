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
  ];
  for (const perm of permissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        '<application',
        `    <uses-permission android:name="${perm}" />\n\n    <application`,
      );
    }
  }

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
            android:foregroundServiceType="mediaPlayback" />
    </application>`,
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Updated AndroidManifest.xml');
}

// 2. Copy Sonora icon PNGs into Android launcher mipmap directories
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
  console.log('Copied Sonora launcher icons into Android mipmap folders');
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

// 4. Configure consistent signing keystore & auto-incrementing versionCode in android/app/build.gradle
const appBuildGradlePath = path.join(androidRoot, 'app', 'build.gradle');
const keystoreSrc = path.resolve('scripts', 'sonora-debug.keystore');
if (fs.existsSync(appBuildGradlePath)) {
  let gradle = fs.readFileSync(appBuildGradlePath, 'utf8');
  const runNumber = Number.parseInt(process.env.GITHUB_RUN_NUMBER || '1', 10);
  const versionCode = Number.isFinite(runNumber) && runNumber > 0 ? 100 + runNumber : 101;
  const versionName = `1.1.${Number.isFinite(runNumber) && runNumber > 0 ? runNumber : 1}`;

  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

  if (fs.existsSync(keystoreSrc)) {
    const keystoreDest = path.join(androidRoot, 'app', 'sonora-debug.keystore');
    fs.copyFileSync(keystoreSrc, keystoreDest);
    if (!gradle.includes('sonora-debug.keystore')) {
      gradle = gradle.replace(
        'buildTypes {',
        `signingConfigs {
        debug {
            storeFile file('sonora-debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
            storeType 'PKCS12'
        }
    }
    buildTypes {`,
      );
    }
  }

  fs.writeFileSync(appBuildGradlePath, gradle, 'utf8');
  console.log(`Configured build.gradle (versionCode=${versionCode}, consistent signing keystore)`);
}

// 5. Add SonoraMediaService.java (native MediaPlayer + AudioFocus + MediaSession) & MainActivity.java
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
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import java.lang.ref.WeakReference;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

public class SonoraMediaService extends Service {
    public static final String ACTION_PLAY_URL = "com.sonora.music.action.PLAY_URL";
    public static final String ACTION_PAUSE = "com.sonora.music.action.PAUSE";
    public static final String ACTION_RESUME = "com.sonora.music.action.RESUME";
    public static final String ACTION_SEEK = "com.sonora.music.action.SEEK";
    public static final String ACTION_SET_VOLUME = "com.sonora.music.action.SET_VOLUME";
    public static final String ACTION_STOP_NATIVE = "com.sonora.music.action.STOP_NATIVE";
    public static final String ACTION_UPDATE = "com.sonora.music.action.UPDATE_MEDIA";
    public static final String ACTION_NOTIF_PREV = "com.sonora.music.action.NOTIF_PREV";
    public static final String ACTION_NOTIF_PLAY_PAUSE = "com.sonora.music.action.NOTIF_PLAY_PAUSE";
    public static final String ACTION_NOTIF_NEXT = "com.sonora.music.action.NOTIF_NEXT";

    public static final String EXTRA_URL = "url";
    public static final String EXTRA_UA = "userAgent";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_START_SEC = "startSec";
    public static final String EXTRA_VOLUME = "volume";
    public static final String EXTRA_MUTED = "muted";
    public static final String EXTRA_GENERATION = "generation";
    public static final String EXTRA_SEEK_SEC = "seekSec";

    private static final String CHANNEL_ID = "sonora_playback_channel";
    private static final int NOTIFICATION_ID = 7401;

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
    private static volatile int cachedDurationMs = 0;
    private static volatile int cachedPositionMs = 0;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private MediaSession mediaSession;
    private MediaPlayer mediaPlayer;

    private String currentTitle = "Sonora";
    private String currentArtist = "";
    private float currentVolume = 0.78f;
    private boolean currentMuted = false;
    private boolean pausedByAudioFocus = false;

    public static long nextGeneration() {
        long g = GEN_COUNTER.incrementAndGet();
        activeGeneration = g;
        endedGeneration = 0L;
        errorGeneration = 0L;
        cachedDurationMs = 0;
        cachedPositionMs = 0;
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

    public static int getDurationMs() {
        SonoraMediaService inst = activeInstance;
        if (inst != null && inst.mediaPlayer != null && nativePrepared) {
            try {
                int d = inst.mediaPlayer.getDuration();
                if (d > 0) cachedDurationMs = d;
            } catch (Exception ignored) {
            }
        }
        return cachedDurationMs;
    }

    public static int getPositionMs() {
        SonoraMediaService inst = activeInstance;
        if (inst != null && inst.mediaPlayer != null && nativePrepared) {
            try {
                int p = inst.mediaPlayer.getCurrentPosition();
                if (p >= 0) cachedPositionMs = p;
            } catch (Exception ignored) {
            }
        }
        return cachedPositionMs;
    }

    private static void notifyEvent(String type, long gen, String extra) {
        WeakReference<MediaCallback> ref = callbackRef;
        MediaCallback cb = ref != null ? ref.get() : null;
        if (cb != null) {
            cb.onMediaEvent(type, gen, extra);
        }
    }

    private final AudioManager.OnAudioFocusChangeListener focusChangeListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            if (nativePlayerActive && mediaPlayer != null && nativePrepared && isPlayerPlayingSafe()) {
                pausedByAudioFocus = true;
                pauseMediaPlayerInternal(false);
            }
        } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
            if (mediaPlayer != null && nativePrepared && !currentMuted) {
                try {
                    float duckVol = Math.max(0.08f, currentVolume * 0.25f);
                    mediaPlayer.setVolume(duckVol, duckVol);
                } catch (Exception ignored) {
                }
            }
        } else if (focusChange == AudioManager.AUDIOFOCUS_GAIN) {
            if (mediaPlayer != null && nativePrepared) {
                applyVolumeToPlayer();
                if (pausedByAudioFocus) {
                    pausedByAudioFocus = false;
                    resumeMediaPlayerInternal(true);
                }
            }
        } else if (focusChange == AudioManager.AUDIOFOCUS_LOSS) {
            pausedByAudioFocus = false;
            if (nativePlayerActive && mediaPlayer != null && nativePrepared) {
                pauseMediaPlayerInternal(true);
            }
        }
    };

    private boolean isPlayerPlayingSafe() {
        try {
            return mediaPlayer != null && mediaPlayer.isPlaying();
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createNotificationChannel();
        initMediaSession();
        acquireLocks();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_STICKY;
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
                long gen = intent.getLongExtra(EXTRA_GENERATION, activeGeneration);

                if (t != null && !t.trim().isEmpty()) currentTitle = t.trim();
                else currentTitle = "Sonora";
                currentArtist = a != null ? a.trim() : "";
                currentVolume = Math.max(0f, Math.min(1f, vol));
                currentMuted = muted;
                pausedByAudioFocus = false;
                activeGeneration = gen;
                activePlaying = true;
                nativePlayerActive = true;

                promoteForeground(true);
                requestAudioFocus();
                updateMediaSessionState(PlaybackState.STATE_BUFFERING, Math.round(startSec * 1000.0));
                startNativeMediaPlayer(url, ua, startSec, gen);
                break;
            }
            case ACTION_PAUSE: {
                pausedByAudioFocus = false;
                if (nativePlayerActive && mediaPlayer != null) {
                    pauseMediaPlayerInternal(false);
                } else {
                    activePlaying = false;
                    updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                    refreshNotification(false);
                }
                break;
            }
            case ACTION_RESUME: {
                pausedByAudioFocus = false;
                acquireLocks();
                requestAudioFocus();
                if (nativePlayerActive && mediaPlayer != null) {
                    resumeMediaPlayerInternal(false);
                } else {
                    activePlaying = true;
                    promoteForeground(true);
                    updateMediaSessionState(PlaybackState.STATE_PLAYING, cachedPositionMs);
                }
                break;
            }
            case ACTION_SEEK: {
                double seekSec = intent.getDoubleExtra(EXTRA_SEEK_SEC, 0.0);
                seekNativeInternal(seekSec);
                break;
            }
            case ACTION_SET_VOLUME: {
                currentVolume = Math.max(0f, Math.min(1f, intent.getFloatExtra(EXTRA_VOLUME, currentVolume)));
                currentMuted = intent.getBooleanExtra(EXTRA_MUTED, currentMuted);
                applyVolumeToPlayer();
                break;
            }
            case ACTION_STOP_NATIVE: {
                releaseMediaPlayer();
                nativePlayerActive = false;
                nativePrepared = false;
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
                    if (nativePlayerActive && mediaPlayer != null) {
                        pauseMediaPlayerInternal(true);
                    } else {
                        activePlaying = false;
                        updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                        refreshNotification(false);
                        notifyEvent("remote_pause", activeGeneration, null);
                    }
                } else {
                    if (nativePlayerActive && mediaPlayer != null) {
                        resumeMediaPlayerInternal(true);
                    } else {
                        activePlaying = true;
                        promoteForeground(true);
                        updateMediaSessionState(PlaybackState.STATE_PLAYING, cachedPositionMs);
                        notifyEvent("remote_play", activeGeneration, null);
                    }
                }
                break;
            }
            case ACTION_UPDATE:
            default: {
                String t = intent.getStringExtra(EXTRA_TITLE);
                String a = intent.getStringExtra(EXTRA_ARTIST);
                if (t != null && !t.trim().isEmpty()) currentTitle = t.trim();
                if (a != null) currentArtist = a.trim();
                activePlaying = true;
                releaseMediaPlayer();
                nativePlayerActive = false;
                promoteForeground(true);
                requestAudioFocus();
                updateMediaSessionState(PlaybackState.STATE_PLAYING, 0L);
                break;
            }
        }
        return START_STICKY;
    }

    private void startNativeMediaPlayer(String url, String ua, double startSec, final long myGen) {
        releaseMediaPlayer();
        if (url == null || url.trim().isEmpty()) {
            errorGeneration = myGen;
            notifyEvent("error", myGen, "URL vacia");
            return;
        }
        try {
            final MediaPlayer mp = new MediaPlayer();
            mediaPlayer = mp;
            nativePrepared = false;
            mp.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            );
            mp.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);

            Map<String, String> headers = new HashMap<>();
            if (ua != null && !ua.trim().isEmpty()) {
                headers.put("User-Agent", ua.trim());
            }
            if (headers.isEmpty()) {
                mp.setDataSource(getApplicationContext(), Uri.parse(url));
            } else {
                mp.setDataSource(getApplicationContext(), Uri.parse(url), headers);
            }

            mp.setOnPreparedListener(preparedMp -> {
                if (preparedMp != mediaPlayer || myGen != activeGeneration) return;
                nativePrepared = true;
                int dur = 0;
                try {
                    dur = preparedMp.getDuration();
                } catch (Exception ignored) {
                }
                if (dur > 0) cachedDurationMs = dur;

                if (startSec > 0.5 && (dur <= 0 || startSec * 1000.0 < dur - 500.0)) {
                    try {
                        preparedMp.seekTo((int) Math.round(startSec * 1000.0));
                        cachedPositionMs = (int) Math.round(startSec * 1000.0);
                    } catch (Exception ignored) {
                    }
                }
                applyVolumeToPlayer();
                if (activePlaying) {
                    try {
                        preparedMp.start();
                    } catch (Exception ignored) {
                    }
                    updateMediaSessionState(PlaybackState.STATE_PLAYING, cachedPositionMs);
                    refreshNotification(true);
                } else {
                    updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                    refreshNotification(false);
                }
                notifyEvent("ready", myGen, String.valueOf(cachedDurationMs > 0 ? cachedDurationMs / 1000.0 : 0.0));
            });

            mp.setOnCompletionListener(completedMp -> {
                if (completedMp != mediaPlayer || myGen != activeGeneration) return;
                nativePrepared = false;
                if (cachedDurationMs > 0) cachedPositionMs = cachedDurationMs;
                endedGeneration = myGen;
                // Keep foreground notification & locks alive while JS queues the next track
                notifyEvent("ended", myGen, null);
            });

            mp.setOnErrorListener((errMp, what, extra) -> {
                if (errMp != mediaPlayer || myGen != activeGeneration) return true;
                nativePrepared = false;
                nativePlayerActive = false;
                errorGeneration = myGen;
                releaseMediaPlayer();
                notifyEvent("error", myGen, "media_error_" + what + "_" + extra);
                return true;
            });

            mp.prepareAsync();
        } catch (Exception ex) {
            nativePrepared = false;
            nativePlayerActive = false;
            errorGeneration = myGen;
            releaseMediaPlayer();
            notifyEvent("error", myGen, ex.getMessage());
        }
    }

    public void pauseMediaPlayerInternal(boolean notifyJs) {
        activePlaying = false;
        if (mediaPlayer != null && nativePrepared) {
            try {
                if (mediaPlayer.isPlaying()) {
                    cachedPositionMs = Math.max(0, mediaPlayer.getCurrentPosition());
                    mediaPlayer.pause();
                }
            } catch (Exception ignored) {
            }
        }
        updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
        refreshNotification(false);
        if (notifyJs) {
            notifyEvent("remote_pause", activeGeneration, null);
        }
    }

    public void resumeMediaPlayerInternal(boolean notifyJs) {
        activePlaying = true;
        promoteForeground(true);
        if (mediaPlayer != null && nativePrepared) {
            try {
                applyVolumeToPlayer();
                mediaPlayer.start();
            } catch (Exception ignored) {
            }
        }
        updateMediaSessionState(PlaybackState.STATE_PLAYING, getPositionMs());
        refreshNotification(true);
        if (notifyJs) {
            notifyEvent("remote_play", activeGeneration, null);
        }
    }

    public void seekNativeInternal(double seconds) {
        int targetMs = Math.max(0, (int) Math.round(seconds * 1000.0));
        cachedPositionMs = targetMs;
        if (mediaPlayer != null && nativePrepared) {
            try {
                mediaPlayer.seekTo(targetMs);
            } catch (Exception ignored) {
            }
        }
        updateMediaSessionState(activePlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, targetMs);
    }

    public void setVolumeInternal(float vol, boolean muted) {
        currentVolume = Math.max(0f, Math.min(1f, vol));
        currentMuted = muted;
        applyVolumeToPlayer();
    }

    public static SonoraMediaService getInstance() {
        return activeInstance;
    }

    private void applyVolumeToPlayer() {
        if (mediaPlayer == null) return;
        float v = currentMuted ? 0f : currentVolume;
        try {
            mediaPlayer.setVolume(v, v);
        } catch (Exception ignored) {
        }
    }

    private void releaseMediaPlayer() {
        nativePrepared = false;
        if (mediaPlayer != null) {
            try {
                mediaPlayer.setOnPreparedListener(null);
                mediaPlayer.setOnCompletionListener(null);
                mediaPlayer.setOnErrorListener(null);
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
                mediaPlayer.reset();
                mediaPlayer.release();
            } catch (Exception ignored) {
            }
            mediaPlayer = null;
        }
    }

    private void promoteForeground(boolean playing) {
        Notification notification = buildNotification(currentTitle, currentArtist, playing);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void refreshNotification(boolean playing) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.notify(NOTIFICATION_ID, buildNotification(currentTitle, currentArtist, playing));
        }
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "SonoraMediaSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                if (nativePlayerActive && mediaPlayer != null && nativePrepared) {
                    resumeMediaPlayerInternal(true);
                } else {
                    activePlaying = true;
                    promoteForeground(true);
                    updateMediaSessionState(PlaybackState.STATE_PLAYING, cachedPositionMs);
                    notifyEvent("remote_play", activeGeneration, null);
                }
            }

            @Override
            public void onPause() {
                if (nativePlayerActive && mediaPlayer != null && nativePrepared) {
                    pauseMediaPlayerInternal(true);
                } else {
                    activePlaying = false;
                    updateMediaSessionState(PlaybackState.STATE_PAUSED, cachedPositionMs);
                    refreshNotification(false);
                    notifyEvent("remote_pause", activeGeneration, null);
                }
            }

            @Override
            public void onStop() {
                onPause();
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

    private void requestAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (audioFocusRequest == null) {
                    audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(
                            new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                .build()
                        )
                        .setOnAudioFocusChangeListener(focusChangeListener)
                        .build();
                }
                audioManager.requestAudioFocus(audioFocusRequest);
            } else {
                audioManager.requestAudioFocus(
                    focusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
                );
            }
        } catch (Exception ignored) {
        }
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && audioFocusRequest != null) {
                audioManager.abandonAudioFocusRequest(audioFocusRequest);
            } else {
                audioManager.abandonAudioFocus(focusChangeListener);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onDestroy() {
        activeInstance = null;
        activePlaying = false;
        nativePlayerActive = false;
        nativePrepared = false;
        releaseMediaPlayer();
        abandonAudioFocus();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) {
            }
            mediaSession = null;
        }
        releaseLocks();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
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
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Sonora::PlaybackWifiLock");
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

        builder
            .setContentTitle(title != null && !title.isEmpty() ? title : "Sonora")
            .setContentText(artist != null && !artist.isEmpty() ? artist : "Sonora")
            .setSmallIcon(getApplicationInfo().icon)
            .setContentIntent(contentIntent)
            .setOngoing(playing)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setVisibility(Notification.VISIBILITY_PUBLIC);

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

  const mainActivityCode = `package ${pkgName};

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity implements SonoraMediaService.MediaCallback {
    private boolean notificationRequested = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        this.keepRunning = true;
        SonoraMediaService.setMediaCallback(this);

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
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new SonoraNativeMediaBridge(), "SonoraNativeMedia");
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        SonoraMediaService.setMediaCallback(this);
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
        if (
            !notificationRequested
                && Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(
                    MainActivity.this,
                    Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
        ) {
            notificationRequested = true;
            ActivityCompat.requestPermissions(
                MainActivity.this,
                new String[] { Manifest.permission.POST_NOTIFICATIONS },
                901
            );
        }
    }

    @Override
    public void onMediaEvent(final String type, final long gen, final String extra) {
        runOnUiThread(() -> {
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
            boolean muted
        ) {
            final long gen = SonoraMediaService.nextGeneration();
            SonoraMediaService.setPlayingFlag(true);
            runOnUiThread(() -> {
                ensureNotificationPermission();
                Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                intent.setAction(SonoraMediaService.ACTION_PLAY_URL);
                intent.putExtra(SonoraMediaService.EXTRA_URL, url != null ? url : "");
                intent.putExtra(SonoraMediaService.EXTRA_TITLE, title != null ? title : "Sonora");
                intent.putExtra(SonoraMediaService.EXTRA_ARTIST, artist != null ? artist : "");
                intent.putExtra(SonoraMediaService.EXTRA_UA, userAgent != null ? userAgent : "");
                intent.putExtra(SonoraMediaService.EXTRA_START_SEC, startSec);
                intent.putExtra(SonoraMediaService.EXTRA_VOLUME, volume);
                intent.putExtra(SonoraMediaService.EXTRA_MUTED, muted);
                intent.putExtra(SonoraMediaService.EXTRA_GENERATION, gen);
                ContextCompat.startForegroundService(MainActivity.this, intent);
            });
            return gen;
        }

        @JavascriptInterface
        public void pausePlayback() {
            runOnUiThread(() -> {
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null && SonoraMediaService.isNativeActive()) {
                    inst.pauseMediaPlayerInternal(false);
                } else {
                    Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                    intent.setAction(SonoraMediaService.ACTION_PAUSE);
                    startService(intent);
                }
            });
        }

        @JavascriptInterface
        public void resumePlayback() {
            runOnUiThread(() -> {
                ensureNotificationPermission();
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null && SonoraMediaService.isNativeActive()) {
                    inst.resumeMediaPlayerInternal(false);
                } else {
                    Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                    intent.setAction(SonoraMediaService.ACTION_RESUME);
                    ContextCompat.startForegroundService(MainActivity.this, intent);
                }
            });
        }

        @JavascriptInterface
        public void seekTo(double seconds) {
            runOnUiThread(() -> {
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null) {
                    inst.seekNativeInternal(seconds);
                } else {
                    Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                    intent.setAction(SonoraMediaService.ACTION_SEEK);
                    intent.putExtra(SonoraMediaService.EXTRA_SEEK_SEC, seconds);
                    startService(intent);
                }
            });
        }

        @JavascriptInterface
        public void setVolume(float volume, boolean muted) {
            runOnUiThread(() -> {
                SonoraMediaService inst = SonoraMediaService.getInstance();
                if (inst != null) {
                    inst.setVolumeInternal(volume, muted);
                } else {
                    Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                    intent.setAction(SonoraMediaService.ACTION_SET_VOLUME);
                    intent.putExtra(SonoraMediaService.EXTRA_VOLUME, volume);
                    intent.putExtra(SonoraMediaService.EXTRA_MUTED, muted);
                    startService(intent);
                }
            });
        }

        @JavascriptInterface
        public void stopNativeAudio() {
            runOnUiThread(() -> {
                Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                intent.setAction(SonoraMediaService.ACTION_STOP_NATIVE);
                startService(intent);
            });
        }

        @JavascriptInterface
        public String getState() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("nativeActive", SonoraMediaService.isNativeActive());
                obj.put("playing", SonoraMediaService.isPlaying());
                obj.put("generation", SonoraMediaService.getActiveGeneration());
                obj.put("endedGen", SonoraMediaService.getEndedGeneration());
                obj.put("errorGen", SonoraMediaService.getErrorGeneration());
                obj.put("positionSec", SonoraMediaService.getPositionMs() / 1000.0);
                obj.put("durationSec", SonoraMediaService.getDurationMs() / 1000.0);
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void setPlaybackState(boolean playing, String title, String artist) {
            SonoraMediaService.setPlayingFlag(playing);
            runOnUiThread(() -> {
                if (playing) {
                    ensureNotificationPermission();
                    Intent intent = new Intent(MainActivity.this, SonoraMediaService.class);
                    intent.setAction(SonoraMediaService.ACTION_UPDATE);
                    intent.putExtra(SonoraMediaService.EXTRA_TITLE, title != null ? title : "Sonora");
                    intent.putExtra(SonoraMediaService.EXTRA_ARTIST, artist != null ? artist : "");
                    ContextCompat.startForegroundService(MainActivity.this, intent);
                } else {
                    stopService(new Intent(MainActivity.this, SonoraMediaService.class));
                }
            });
        }
    }
}
`;
  fs.writeFileSync(mainActivity, mainActivityCode, 'utf8');
  console.log('Configured MainActivity.java and SonoraMediaService.java');
}
