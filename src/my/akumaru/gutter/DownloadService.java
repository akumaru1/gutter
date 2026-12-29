package my.akumaru.gutter;

import android.app.*;
import android.content.*;
import android.os.*;

/** Keeps downloads running while the app is in the background. */
public class DownloadService extends Service {
    private static volatile String text = "Downloading comics"; private static volatile boolean wantOn, up;
    private PowerManager.WakeLock lock;

    static void set(final Context c, final boolean on, final String t) {
        if (t.length() > 0) text = t;
        final boolean change = on != wantOn; wantOn = on;
        new Handler(Looper.getMainLooper()).post(new Runnable() { public void run() {
            try {
                Intent i = new Intent(c, DownloadService.class);
                if (!wantOn) { if (up) c.stopService(i); }
                else if (up) ((NotificationManager) c.getSystemService(NOTIFICATION_SERVICE)).notify(7, note(c));
                else if (change) c.startService(i); // the app is on screen here, so a normal start is allowed
            } catch (Throwable e) { /* the download still runs while the app is open */ }
        } });
    }
    static Notification note(Context c) throws Exception {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) { // built against an older SDK, so newer calls go through reflection
            Class<?> ch = Class.forName("android.app.NotificationChannel");
            Object o = ch.getConstructor(String.class, CharSequence.class, int.class).newInstance("dl", "Downloads", 2);
            NotificationManager.class.getMethod("createNotificationChannel", ch).invoke(c.getSystemService(NOTIFICATION_SERVICE), o);
            b = Notification.Builder.class.getConstructor(Context.class, String.class).newInstance(c, "dl");
        } else b = new Notification.Builder(c);
        PendingIntent p = PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT | 0x04000000);
        return b.setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("Downloading comics").setContentText(text).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(p).build();
    }
    @Override public int onStartCommand(Intent i, int flags, int id) {
        try {
            startForeground(7, note(this)); up = true;
            if (lock == null) { lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gutter:dl"); lock.acquire(3 * 60 * 60 * 1000L); }
        } catch (Throwable e) { stopSelf(); }
        if (!wantOn) stopSelf();
        return START_NOT_STICKY;
    }
    @Override public void onDestroy() { up = false; if (lock != null && lock.isHeld()) lock.release(); lock = null; super.onDestroy(); }
    @Override public IBinder onBind(Intent i) { return null; }
}
