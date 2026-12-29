package my.akumaru.gutter;

import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;

/** Everything that talks to Codex or the disk. No Android classes here, so it can be tested on a PC. */
public class Core {
    public interface Thumb { byte[] make(File src, int width) throws Exception; }
    public interface Events { void event(String name, String json); void busy(boolean downloading, String text); }

    public static class Res { public int status; public String type = ""; public byte[] body = new byte[0]; }

    private final File files, cache, books, docs;
    private final Thumb thumb;
    private volatile Events events;
    private final Map<String, String> cookies = new TreeMap<String, String>();
    private volatile String server = "";              // the address in use, always one of the two below
    private final String[] address = { "", "" };       // two ways to reach the same Codex, such as at home and outside. They share the sign in and all data
    private final Object cookieLock = new Object();
    private static final long CACHE_MAX = 700L * 1024 * 1024;
    private long written = 0;

    public Core(File filesDir, File cacheDir, Thumb thumb) {
        this.thumb = thumb; files = filesDir; cache = new File(cacheDir, "pages");
        books = new File(files, "books"); docs = new File(files, "docs");
        cache.mkdirs(); books.mkdirs(); docs.mkdirs();
        String s = readDoc("_session");
        if (s != null) for (String l : s.split("\n")) {
            int i = l.indexOf('='); if (i < 1) continue;
            if (l.startsWith("server=")) server = l.substring(7); else if (l.startsWith("address1=")) address[0] = l.substring(9); else if (l.startsWith("address2=")) address[1] = l.substring(9); else cookies.put(l.substring(0, i), l.substring(i + 1));
        }
        if (address[0].length() == 0) address[0] = server; // saved by 1.3 or older
        new Thread(new Runnable() { public void run() { trimCache(); } }).start();
    }
    public void setEvents(Events e) { events = e; }
    public String server() { return server; }

    // ---------- small documents (settings, progress, panels) ----------
    private File doc(String name) { return new File(docs, name.replaceAll("[^A-Za-z0-9_-]", "_") + ".json"); }
    public String readDoc(String name) {
        synchronized (docs) {
            try { File f = doc(name); return f.exists() ? new String(readAll(new FileInputStream(f)), "UTF-8") : null; } catch (IOException e) { return null; }
        }
    }
    public void writeDoc(String name, String text) throws IOException {
        synchronized (docs) {
            if (text == null || text.length() == 0) { doc(name).delete(); return; }
            writeFile(doc(name), text.getBytes("UTF-8"));
        }
    }
    private static void writeFile(File f, byte[] b) throws IOException { // write beside, then swap, so a crash never leaves half a file
        File t = new File(f.getParentFile(), f.getName() + "." + Thread.currentThread().getId() + ".tmp");
        FileOutputStream o = new FileOutputStream(t);
        try { o.write(b); o.getFD().sync(); } finally { o.close(); }
        if (!t.renameTo(f)) { f.delete(); if (!t.renameTo(f)) throw new IOException("cannot save " + f.getName()); }
    }
    private static byte[] readAll(InputStream in) throws IOException {
        try { ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[32768]; int n; while ((n = in.read(b)) > 0) o.write(b, 0, n); return o.toByteArray(); } finally { in.close(); }
    }

    // ---------- network ----------
    public static String cleanUrl(String u) {
        u = u.trim(); if (!u.matches("(?i)^https?://.*")) u = "http://" + u;
        int q = u.indexOf('?'); if (q > 0) u = u.substring(0, q); q = u.indexOf('#'); if (q > 0) u = u.substring(0, q);
        u = u.replaceAll("/(api/v4|folders|publishers|series|comics|auth|admin)(/.*)?$", "");
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        return u;
    }
    public Res http(String method, String path, String body) throws IOException { return http(server, method, path, body, 20000); }
    private Res http(String base, String method, String path, String body, int timeout) throws IOException { return http(base, method, path, body, timeout, true); }
    private Res http(String base, String method, String path, String body, int timeout, boolean keepCookies) throws IOException {
        if (base.length() == 0) throw new IOException("No server set");
        HttpURLConnection c = (HttpURLConnection) new URL(base + (path.startsWith("/opds/") ? "" : "/api/v4") + path).openConnection();
        c.setConnectTimeout(7000); c.setReadTimeout(timeout); c.setInstanceFollowRedirects(false);
        setMethod(c, method);
        c.setRequestProperty("Accept", path.contains("/pages/") || path.contains("/cover") ? "image/*,*/*" : "application/json");
        String token = null;
        synchronized (cookieLock) {
            StringBuilder b = new StringBuilder();
            for (Map.Entry<String, String> e : cookies.entrySet()) { if (b.length() > 0) b.append("; "); b.append(e.getKey()).append('=').append(e.getValue()); if (e.getKey().toLowerCase().contains("csrf")) token = e.getValue(); }
            if (b.length() > 0) c.setRequestProperty("Cookie", b.toString());
        }
        if (!method.equals("GET")) {
            if (token != null) c.setRequestProperty("X-CSRFToken", token);
            c.setRequestProperty("Referer", base + "/"); c.setRequestProperty("Origin", origin(base));
            byte[] b = (body == null ? "{}" : body).getBytes("UTF-8");
            c.setRequestProperty("Content-Type", "application/json"); c.setDoOutput(true); c.setFixedLengthStreamingMode(b.length);
            OutputStream o = c.getOutputStream(); o.write(b); o.close();
        }
        Res r = new Res(); r.status = c.getResponseCode(); r.type = c.getContentType() == null ? "" : c.getContentType();
        if (r.status >= 300 && r.status < 400) throw new IOException("The server redirects to " + c.getHeaderField("Location") + ". Use that address instead.");
        boolean changed = false;
        if (keepCookies) for (Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) if ("Set-Cookie".equalsIgnoreCase(h.getKey())) for (String v : h.getValue()) {
            int e = v.indexOf('='), s = v.indexOf(';'); if (e < 1) continue; if (s < 0) s = v.length();
            String val = v.substring(e + 1, s), name = v.substring(0, e).trim();
            synchronized (cookieLock) { if (val.length() == 0 || val.equals("\"\"")) cookies.remove(name); else cookies.put(name, val); } changed = true;
        }
        InputStream in = r.status >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in != null) r.body = readAll(in);
        int len = c.getContentLength(); if (r.status < 400 && len >= 0 && c.getContentEncoding() == null && r.body.length < len) throw new IOException("Connection was cut");
        if (changed) saveSession();
        return r;
    }
    private static String origin(String base) throws IOException { URL u = new URL(base); return u.getProtocol() + "://" + u.getAuthority(); }
    private static void setMethod(HttpURLConnection c, String m) throws IOException {
        try { c.setRequestMethod(m); } catch (ProtocolException e) { // desktop Java only: it does not know PATCH
            try { java.lang.reflect.Field f = HttpURLConnection.class.getDeclaredField("method"); f.setAccessible(true); f.set(c, m); } catch (Exception x) { throw e; }
        }
    }
    private void saveSession() throws IOException {
        StringBuilder b = new StringBuilder("server=" + server + "\naddress1=" + address[0] + "\naddress2=" + address[1] + "\n");
        synchronized (cookieLock) { for (Map.Entry<String, String> e : cookies.entrySet()) b.append(e.getKey()).append('=').append(e.getValue()).append('\n'); }
        writeDoc("_session", b.toString());
    }
    /** Returns "" when signed in, otherwise a message to show. */
    public String login(String url, String user, String pass) throws IOException {
        String base = cleanUrl(url); Map<String, String> old;
        synchronized (cookieLock) { old = new TreeMap<String, String>(cookies); cookies.clear(); }
        boolean ok = false;
        try {
            Res v = http(base, "GET", "/auth/csrf", null, 15000);
            if (v.status != 200 || !new String(v.body, "UTF-8").contains("csrf")) return "This address does not answer like a Codex server.";
            Res r = http(base, "POST", "/auth/login", "{\"login\":" + quote(user) + ",\"password\":" + quote(pass) + "}", 15000);
            if (r.status == 400 || r.status == 401) return "Wrong username or password.";
            if (r.status == 429) return "Too many tries. Wait a minute, then try again.";
            if (r.status >= 300) return "Codex refused the sign in (" + r.status + ").";
            Res p = http(base, "GET", "/auth/profile", null, 15000);
            if (p.status != 200) return "Signed in, but Codex did not keep the session (" + p.status + ").";
            ok = true; if (!base.equals(address[0]) && !base.equals(address[1])) address[second() ? 1 : 0] = base; server = base; saveSession(); return "";
        } finally { if (!ok) { synchronized (cookieLock) { cookies.clear(); cookies.putAll(old); } saveSession(); } }
    }
    public void logout() throws IOException {
        try { http("POST", "/auth/logout", "{}"); } catch (IOException e) { /* offline: just forget it here */ }
        synchronized (cookieLock) { cookies.clear(); } saveSession();
    }
    private boolean second() { return address[1].length() > 0 && server.equals(address[1]); }
    /** "1 or 2, the one in use", then both addresses, one per line */
    public String addresses() { return (second() ? 2 : 1) + "\n" + address[0] + "\n" + address[1]; }
    public void use(int n) throws IOException { String to = address[n - 1]; if (to.length() == 0) throw new IOException("No address saved"); server = to; saveSession(); }
    /** Saves the second address, or removes it when empty. Returns "" when saved, otherwise a message. Throws when it cannot be reached, then unchecked = true saves it anyway. */
    public String setSecond(String url, boolean unchecked) throws IOException {
        boolean using = second();
        if (url.trim().length() == 0) { address[1] = ""; if (using) server = address[0]; saveSession(); return ""; }
        String base = cleanUrl(url); new URL(base);
        if (base.equals(address[0])) return "This is the same as the first address.";
        if (!unchecked) { // only the same Codex knows this sign in, so that is the proof that comics and progress match
            Res r = http(base, "GET", "/auth/profile", null, 15000, false); // a wrong server must not change the sign in
            if (r.status == 401 || r.status == 403) return "This Codex does not know your sign in. Check that the address is for the same server.";
            if (r.status != 200 || !new String(r.body, "UTF-8").contains("\"username\"")) return "This address does not answer like a Codex server.";
        }
        address[1] = base; if (using) server = base; saveSession(); return "";
    }
    static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) { if (c == '"' || c == '\\') b.append('\\').append(c); else if (c < 32) b.append(String.format("\\u%04x", (int) c)); else b.append(c); }
        return b.append('"').toString();
    }

    // ---------- pages, covers, thumbnails ----------
    private final ConcurrentHashMap<String, Object> locks = new ConcurrentHashMap<String, Object>();
    private Object lock(String k) { Object n = new Object(), o = locks.putIfAbsent(k, n); return o == null ? n : o; }

    /** path: page/PK/N, cover/PK, thumb/PK/N  (query is only a cache key made by the app) */
    public Res image(String path, String version) {
        String[] p = path.split("/"); Res r = new Res();
        try {
            int pk = Integer.parseInt(p[1]); String v = version == null ? "" : version.replaceAll("[^0-9]", "");
            if (p[0].equals("page")) r.body = readAll(new FileInputStream(page(pk, Integer.parseInt(p[2]), v)));
            else if (p[0].equals("cover")) r.body = readAll(new FileInputStream(cover(pk, v)));
            else if (p[0].equals("thumb")) {
                int n = Integer.parseInt(p[2]); File t = new File(cache, "t" + pk + "_" + v + "_" + n);
                synchronized (lock(t.getName())) {
                    if (!t.exists()) { byte[] b = thumb.make(page(pk, n, v), 220); writeFile(t, b); }
                    r.body = readAll(new FileInputStream(t));
                }
            } else { r.status = 404; return r; }
            r.type = sniff(r.body); r.status = 200;
        } catch (FileNotFoundException e) { r.status = 404; r.type = "text/plain"; r.body = msg(e); }
        catch (Exception e) { r.status = 504; r.type = "text/plain"; r.body = msg(e); }
        return r;
    }
    private static byte[] msg(Exception e) { return String.valueOf(e.getMessage()).getBytes(); }
    static String sniff(byte[] b) {
        if (b.length > 12) {
            if (b[0] == (byte) 0xFF && b[1] == (byte) 0xD8) return "image/jpeg";
            if (b[0] == (byte) 0x89 && b[1] == 'P') return "image/png";
            if (b[0] == 'G' && b[1] == 'I') return "image/gif";
            if (b[0] == 'R' && b[8] == 'W') return "image/webp";
            if (b[4] == 'f' && b[5] == 't' && b[6] == 'y') return "image/avif";
        }
        return "image/jpeg";
    }
    private File bookDir(int pk) { return new File(books, String.valueOf(pk)); }
    private File page(int pk, int n, String v) throws IOException {
        File d = new File(bookDir(pk), "p" + n); if (d.exists()) return d;
        File c = new File(cache, "p" + pk + "_" + v + "_" + n);
        synchronized (lock(c.getName())) {
            if (c.exists()) { c.setLastModified(System.currentTimeMillis()); return c; }
            writeFile(c, fetchPage(pk, n)); grown(c.length()); return c;
        }
    }
    private byte[] fetchPage(int pk, int n) throws IOException {
        Res r = http(server, "GET", "/comics/" + pk + "/pages/" + n + "?serve=image", null, 60000);
        if (r.status == 404) throw new FileNotFoundException("Codex cannot find this page");
        if (r.status != 200) throw new IOException("Codex answered " + r.status);
        if (r.body.length < 32 || r.type.contains("json") || r.type.contains("html")) throw new IOException("Codex did not send an image");
        return r.body;
    }
    private File cover(int pk, String v) throws IOException {
        File d = new File(bookDir(pk), "cover"); if (d.exists()) return d;
        File c = new File(cache, "c" + pk + "_" + v);
        synchronized (lock(c.getName())) {
            if (c.exists()) return c;
            Res r = http("GET", "/comics/" + pk + "/cover", null);
            if (r.status != 200 || r.type.contains("json")) throw new IOException("No cover");
            writeFile(c, r.body); return c;
        }
    }
    private synchronized void grown(long n) { written += n; if (written > 60L * 1024 * 1024) { written = 0; new Thread(new Runnable() { public void run() { trimCache(); } }).start(); } }
    private void trimCache() {
        File[] l = cache.listFiles(); if (l == null) return; long sum = 0; final Map<File, Long> t = new HashMap<File, Long>();
        for (File f : l) { sum += f.length(); t.put(f, f.lastModified()); if (f.getName().endsWith(".tmp") && f.lastModified() < System.currentTimeMillis() - 600000) f.delete(); }
        if (sum <= CACHE_MAX) return;
        Arrays.sort(l, new Comparator<File>() { public int compare(File a, File b) { return Long.compare(t.get(a), t.get(b)); } });
        for (File f : l) { if (sum < CACHE_MAX * 7 / 10) break; if (f.getName().startsWith("c")) continue; sum -= f.length(); f.delete(); }
    }
    public long clearCache() { long n = 0; File[] l = cache.listFiles(); if (l != null) for (File f : l) { n += f.length(); f.delete(); } return n; }

    // ---------- downloads: page by page, so CBZ, CBR and PDF all work and a stop can continue later ----------
    private final LinkedHashMap<Integer, Integer> queue = new LinkedHashMap<Integer, Integer>();
    private Thread worker; private volatile int current = -1; private volatile boolean paused;

    public void download(int pk, int pages) {
        synchronized (queue) {
            queue.put(pk, pages); saveQueue();
            if (worker == null) { worker = new Thread(new Runnable() { public void run() { work(); } }, "downloads"); worker.start(); }
        }
        state(pk, "queued", countPages(pk), pages, "");
    }
    public void resumeDownloads() {
        String s = readDoc("_queue"); if (s == null) return;
        for (String l : s.split("\n")) { String[] a = l.split(" "); if (a.length == 2) download(Integer.parseInt(a[0]), Integer.parseInt(a[1])); }
    }
    private void saveQueue() { StringBuilder b = new StringBuilder(); for (Map.Entry<Integer, Integer> e : queue.entrySet()) b.append(e.getKey()).append(' ').append(e.getValue()).append('\n'); try { writeDoc("_queue", b.toString()); } catch (IOException e) { /* only affects resume */ } }
    public void removeBook(int pk) {
        synchronized (queue) { queue.remove(pk); saveQueue(); }
        synchronized (lock("book" + pk)) { File[] l = bookDir(pk).listFiles(); if (l != null) for (File f : l) f.delete(); bookDir(pk).delete(); }
        state(pk, "none", 0, 0, "");
    }
    private int countPages(int pk) { String[] l = bookDir(pk).list(); int n = 0; if (l != null) for (String s : l) if (s.matches("p\\d+")) n++; return n; }
    private void state(int pk, String st, int have, int of, String err) {
        Events e = events; if (e != null) e.event("dl", "{\"pk\":" + pk + ",\"state\":\"" + st + "\",\"have\":" + have + ",\"of\":" + of + ",\"error\":" + quote(err) + "}");
    }
    /** "pk have bytes state" per line */
    public String bookList() {
        StringBuilder b = new StringBuilder(); String[] l = books.list(); if (l == null) return "";
        for (String s : l) if (s.matches("\\d+")) {
            int pk = Integer.parseInt(s); long size = 0; File[] f = bookDir(pk).listFiles(); if (f != null) for (File x : f) size += x.length(); boolean q; synchronized (queue) { q = queue.containsKey(pk); }
            b.append(pk).append(' ').append(countPages(pk)).append(' ').append(size).append(' ').append(new File(bookDir(pk), "done").exists() ? "done" : q ? "queued" : "stopped").append('\n');
        }
        return b.toString();
    }
    private boolean wanted(int pk) { synchronized (queue) { return queue.containsKey(pk); } }
    private void work() {
        int fails = 0; Events ev = events; if (ev != null) ev.busy(true, "Downloading comics");
        while (true) {
            int pk, of;
            synchronized (queue) {
                if (queue.isEmpty()) { worker = null; current = -1; break; }
                Map.Entry<Integer, Integer> e = queue.entrySet().iterator().next(); pk = e.getKey(); of = e.getValue();
            }
            current = pk; File dir = bookDir(pk); String err = "";
            try {
                dir.mkdirs(); state(pk, "running", countPages(pk), of, "");
                if (!new File(dir, "cover").exists()) try { Res c = http("GET", "/comics/" + pk + "/cover", null); if (c.status == 200 && !c.type.contains("json")) save(pk, "cover", c.body); } catch (IOException e) { /* the page fetch below reports it */ }
                for (int n = 0; n < of && wanted(pk); n++) {
                    if (new File(dir, "p" + n).exists()) continue;
                    byte[] b = null; for (int t = 0; b == null; t++) try { b = fetchPage(pk, n); } catch (FileNotFoundException e) { throw e; } catch (IOException e) { if (t >= 3) throw e; Thread.sleep(1500L * (t + 1)); }
                    if (!wanted(pk)) break;
                    save(pk, "p" + n, b); fails = 0; int have = countPages(pk); state(pk, "running", have, of, "");
                    ev = events; if (ev != null) ev.busy(true, "Page " + have + " of " + of);
                }
                if (wanted(pk)) { save(pk, "done", new byte[]{1}); }
            } catch (Exception e) { err = e.getMessage() == null ? e.toString() : e.getMessage(); }
            boolean still; synchronized (queue) { still = queue.remove(pk) != null; saveQueue(); }
            if (still) state(pk, err.length() == 0 ? "done" : "stopped", countPages(pk), of, err);
        }
        ev = events; if (ev != null) ev.busy(false, "");
    }
    private void save(int pk, String name, byte[] b) throws IOException { synchronized (lock("book" + pk)) { if (!wanted(pk)) return; bookDir(pk).mkdirs(); writeFile(new File(bookDir(pk), name), b); } }

    /** One entry point for the app's screens. */
    public String call(String op, String a, String b, String c) throws Exception {
        if (op.equals("http")) { Res r = http(a, b, c == null || c.length() == 0 ? null : c); return r.status + "\n" + new String(r.body, "UTF-8"); }
        if (op.equals("read")) { String s = readDoc(a); return s == null ? "" : s; }
        if (op.equals("write")) { if (a.startsWith("_")) throw new IOException("reserved"); writeDoc(a, b); return ""; }
        if (op.equals("login")) { String[] u = b.split("\n", 2); return login(a, u[0], u.length > 1 ? u[1] : ""); }
        if (op.equals("logout")) { logout(); return ""; }
        if (op.equals("server")) return server;
        if (op.equals("addresses")) return addresses();
        if (op.equals("use")) { use(Integer.parseInt(a)); return ""; }
        if (op.equals("second")) return setSecond(a, b.equals("unchecked"));
        if (op.equals("download")) { download(Integer.parseInt(a), Integer.parseInt(b)); return ""; }
        if (op.equals("remove")) { removeBook(Integer.parseInt(a)); return ""; }
        if (op.equals("books")) return bookList();
        if (op.equals("resume")) { resumeDownloads(); return ""; }
        if (op.equals("clearcache")) return String.valueOf(clearCache());
        throw new IOException("unknown " + op);
    }
}
