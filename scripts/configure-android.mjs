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

// 3. Configure dark status/navigation bar colors in styles.xml
const stylesPath = path.join(resDir, 'values', 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let stylesXml = fs.readFileSync(stylesPath, 'utf8');
  if (!stylesXml.includes('android:statusBarColor')) {
    stylesXml = stylesXml.replace(
      '<item name="windowNoTitle">true</item>',
      `<item name="windowNoTitle">true</item>
        <item name="android:statusBarColor">#09090b</item>
        <item name="android:navigationBarColor">#000000</item>`,
    );
    fs.writeFileSync(stylesPath, stylesXml, 'utf8');
    console.log('Updated Android styles.xml system bar colors');
  }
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

// 5. Add SonoraMediaService.java & update MainActivity.java for safe-area insets + background playback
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
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

public class SonoraMediaService extends Service {
    public static final String ACTION_UPDATE = "com.sonora.music.action.UPDATE_MEDIA";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    private static final String CHANNEL_ID = "sonora_playback_channel";
    private static final int NOTIFICATION_ID = 7401;

    private static volatile boolean activePlaying = false;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    public static boolean isPlaying() {
        return activePlaying;
    }

    public static void setPlayingFlag(boolean playing) {
        activePlaying = playing;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        acquireLocks();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = "Sonora";
        String artist = "Reproduciendo en segundo plano";
        if (intent != null) {
            String t = intent.getStringExtra(EXTRA_TITLE);
            String a = intent.getStringExtra(EXTRA_ARTIST);
            if (t != null && !t.trim().isEmpty()) title = t.trim();
            if (a != null && !a.trim().isEmpty()) artist = a.trim();
        }
        activePlaying = true;
        Notification notification = buildNotification(title, artist);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        activePlaying = false;
        releaseLocks();
        stopForeground(true);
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

    private Notification buildNotification(String title, String artist) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(artist)
            .setSmallIcon(getApplicationInfo().icon)
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build();
    }
}
`;
  fs.writeFileSync(path.join(activityDir, 'SonoraMediaService.java'), serviceCode, 'utf8');

  const mainActivityCode = `package ${pkgName};

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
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

public class MainActivity extends BridgeActivity {
    private boolean notificationRequested = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        this.keepRunning = true;

        // Keep top status bar (clock, battery) & bottom navigation controls visible
        WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
        getWindow().setStatusBarColor(Color.parseColor("#09090b"));
        getWindow().setNavigationBarColor(Color.parseColor("#000000"));
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
            getWindow(),
            getWindow().getDecorView()
        );
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }

        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentRoot, (view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentRoot);
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            webView.addJavascriptInterface(new SonoraNativeMediaBridge(), "SonoraNativeMedia");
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

    private void keepAudioAliveIfPlaying() {
        if (SonoraMediaService.isPlaying() && this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.onResume();
            webView.resumeTimers();
        }
    }

    private class SonoraNativeMediaBridge {
        @JavascriptInterface
        public void setPlaybackState(boolean playing, String title, String artist) {
            SonoraMediaService.setPlayingFlag(playing);
            runOnUiThread(() -> {
                if (playing) {
                    if (
                        !notificationRequested &&
                        Build.VERSION.SDK_INT >= 33 &&
                        ContextCompat.checkSelfPermission(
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
