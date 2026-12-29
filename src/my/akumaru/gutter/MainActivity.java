package my.akumaru.gutter;

import android.app.Activity;
import android.content.*;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;

public class MainActivity extends Activity {
    static final String HOST = "app.local";
    static Core core;                       // survives screen rotation and activity restarts
    private WebView web;
    private volatile String insets = "24,0,0,0";
    private volatile boolean volumeKeys = false, immersive = false;
    private final ExecutorService pool = Executors.newFixedThreadPool(6);
    private final Handler main = new Handler(Looper.getMainLooper());

    static synchronized Core core(Context c) {
        if (core == null) core = new Core(c.getFilesDir(), c.getCacheDir(), new Core.Thumb() {
            public byte[] make(File src, int width) throws Exception {
                BitmapFactory.Options o = new BitmapFactory.Options(); o.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(src.getPath(), o); if (o.outWidth <= 0) throw new IOException("Cannot read this image");
                int s = 1; while (o.outWidth / (s * 2) >= width) s *= 2;
                o = new BitmapFactory.Options(); o.inSampleSize = s; o.inPreferredConfig = Bitmap.Config.RGB_565;
                Bitmap b = BitmapFactory.decodeFile(src.getPath(), o); if (b == null) throw new IOException("Cannot read this image");
                Bitmap t = Bitmap.createScaledBitmap(b, width, Math.max(1, b.getHeight() * width / b.getWidth()), true);
                ByteArrayOutputStream out = new ByteArrayOutputStream(); t.compress(Bitmap.CompressFormat.JPEG, 80, out);
                if (t != b) t.recycle(); b.recycle(); return out.toByteArray();
            }
        });
        return core;
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        final Core core = core(getApplicationContext());
        Window w = getWindow(); w.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(0xFF0C0C11));
        w.setStatusBarColor(0); w.setNavigationBarColor(0);
        if (Build.VERSION.SDK_INT >= 28) try { // draw beside the camera hole
            WindowManager.LayoutParams p = w.getAttributes(); WindowManager.LayoutParams.class.getField("layoutInDisplayCutoutMode").setInt(p, 1); w.setAttributes(p);
        } catch (Exception e) { /* older phone: keep the default */ }

        web = new WebView(this); web.setBackgroundColor(0xFF0C0C11); web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setHapticFeedbackEnabled(false);
        WebSettings s = web.getSettings(); s.setJavaScriptEnabled(true); s.setAllowFileAccess(false); s.setAllowContentAccess(false);
        s.setSupportZoom(false); s.setTextZoom(100); s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return serve(r.getUrl()); }
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) { return !HOST.equals(Uri.parse(url).getHost()); }
            // called on Android 8+ when the system stops the web renderer: reload instead of closing the app
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { main.post(new Runnable() { public void run() { recreate(); } }); return true; }
        });
        web.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            public WindowInsets onApplyWindowInsets(View v, WindowInsets i) {
                float d = getResources().getDisplayMetrics().density;
                insets = Math.round(i.getStableInsetTop() / d) + "," + Math.round(i.getStableInsetBottom() / d) + "," + Math.round(i.getStableInsetLeft() / d) + "," + Math.round(i.getStableInsetRight() / d);
                js("window.onNative&&onNative('insets','" + insets + "')"); return v.onApplyWindowInsets(i);
            }
        });
        setContentView(web); bars();
        core.setEvents(new Core.Events() {
            public void event(String name, String json) { js("window.onNative&&onNative(" + Core.quote(name) + "," + json + ")"); }
            public void busy(boolean on, String text) { DownloadService.set(getApplicationContext(), on, text); }
        });
        web.loadUrl("https://" + HOST + "/index.html");
    }

    private void js(final String code) { main.post(new Runnable() { public void run() { if (web != null) web.evaluateJavascript(code, null); } }); }

    private WebResourceResponse serve(Uri u) {
        if (!HOST.equals(u.getHost())) return reply(403, "text/plain", new byte[0], false);
        String p = u.getPath() == null ? "" : u.getPath(); if (p.startsWith("/")) p = p.substring(1);
        if (p.startsWith("img/")) { Core.Res r = core.image(p.substring(4), u.getQueryParameter("v")); return reply(r.status, r.type, r.body, r.status == 200); }
        try {
            InputStream in = getAssets().open(p); String t = p.endsWith(".html") ? "text/html" : p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : p.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
            return new WebResourceResponse(t, "utf-8", in);
        } catch (IOException e) { return reply(404, "text/plain", new byte[0], false); }
    }
    private static WebResourceResponse reply(int status, String type, byte[] body, boolean keep) {
        Map<String, String> h = new HashMap<String, String>(); h.put("Cache-Control", keep ? "max-age=600" : "no-store");
        return new WebResourceResponse(type, null, status, status == 200 ? "OK" : "Error", h, new ByteArrayInputStream(body));
    }

    class Bridge {
        @JavascriptInterface public void call(final int id, final String op, final String a, final String b, final String c) {
            pool.execute(new Runnable() { public void run() {
                String out; boolean ok = true;
                try { out = core.call(op, a, b, c); } catch (Throwable e) { ok = false; out = friendly(e); }
                js("onReply(" + id + "," + ok + "," + jsQuote(out) + ")");
            } });
        }
        @JavascriptInterface public void screen(final boolean full, final boolean awake, boolean volume) {
            volumeKeys = volume; immersive = full;
            main.post(new Runnable() { public void run() {
                if (awake) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                bars();
            } });
        }
        @JavascriptInterface public String insets() { return insets; }
        @JavascriptInterface public void leave() { main.post(new Runnable() { public void run() { moveTaskToBack(true); } }); }
    }
    static String friendly(Throwable e) {
        if (e instanceof java.net.UnknownHostException) return "Cannot find that address.";
        if (e instanceof java.net.SocketTimeoutException) return "The server took too long to answer.";
        if (e instanceof java.net.ConnectException || e instanceof java.net.NoRouteToHostException) return "Cannot reach the server.";
        return e.getMessage() == null ? e.toString() : e.getMessage();
    }
    static String jsQuote(String s) { return Core.quote(s).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"); }

    private void bars() {
        int f = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
        if (immersive) f |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
        getWindow().getDecorView().setSystemUiVisibility(f);
    }
    @Override public void onWindowFocusChanged(boolean has) { super.onWindowFocusChanged(has); if (has) bars(); }
    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if (volumeKeys && (k == KeyEvent.KEYCODE_VOLUME_DOWN || k == KeyEvent.KEYCODE_VOLUME_UP)) {
            if (e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) js("onNative('key'," + (k == KeyEvent.KEYCODE_VOLUME_DOWN ? "'next'" : "'prev'") + ")");
            return true;
        }
        return super.dispatchKeyEvent(e);
    }
    @Override public void onBackPressed() { js("window.onNative?onNative('back',0):Native.leave()"); }
    @Override protected void onResume() { super.onResume(); web.onResume(); js("window.onNative&&onNative('resume',0)"); }
    @Override protected void onPause() { js("window.onNative&&onNative('pause',0)"); super.onPause(); }
    @Override protected void onDestroy() { if (web != null) { ((ViewGroup) web.getParent()).removeView(web); web.destroy(); web = null; } pool.shutdown(); super.onDestroy(); }
}
