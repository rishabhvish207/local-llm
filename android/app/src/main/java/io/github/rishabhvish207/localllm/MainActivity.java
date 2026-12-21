package io.github.rishabhvish207.localllm;

import android.app.*;
import android.content.*;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.os.*;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.*;
import android.view.WindowInsets;
import org.json.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    static { System.loadLibrary("inference"); }
    private native String generateNative(byte[] path, byte[][] input, int threads, int limit);
    private native void cancelNative(boolean stop);
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean cancelled;
    private WebView web;
    private SQLiteDatabase db;
    private File library;
    private static final String ORIGIN = "https://appassets.androidplatform.net/";
    private static final String STARTER = "https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/09816acd5d99df7be770d85ea30822623dab342c/SmolLM2-135M-Instruct-Q4_K_M.gguf?download=true";
    private static final String SHA = "2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d";

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        library = new File(getFilesDir(), "models");
        library.mkdirs();
        db = openOrCreateDatabase("workspace.sqlite", MODE_PRIVATE, null);
        db.execSQL("CREATE TABLE IF NOT EXISTS state (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
        web = new WebView(this);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setBlockNetworkLoads(true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                for (String asset : new String[]{"index.html","app.js","app.css"}) {
                    if (!url.equals(ORIGIN + asset)) continue;
                    String mime = asset.endsWith("js") ? "application/javascript" : asset.endsWith("css") ? "text/css" : "text/html";
                    try { return new WebResourceResponse(mime, "UTF-8", getAssets().open(asset)); }
                    catch (IOException ignored) { break; }
                }
                return new WebResourceResponse("text/plain", "UTF-8", null);
            }
        });
        web.addJavascriptInterface(new Bridge(), "device");
        setContentView(web);
        web.loadUrl(ORIGIN + "index.html");
    }

    private void emit(String event, String data) {
        runOnUiThread(() -> {
            if (!isDestroyed()) web.evaluateJavascript("window.receive(" + JSONObject.quote(event) + "," + JSONObject.quote(data) + ")", null);
        });
    }
    public void onToken(byte[] data) { emit("token", Base64.encodeToString(data, Base64.NO_WRAP)); }
    private long freeMemory() {
        ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
        getSystemService(ActivityManager.class).getMemoryInfo(info);
        return info.availMem;
    }
    private int heat() { return getSystemService(PowerManager.class).getCurrentThermalStatus(); }
    private File model(String id) {
        if (!id.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("Invalid model ID.");
        return new File(library, id + ".gguf");
    }

    private interface Operation { String run() throws Exception; }
    private void start(Operation task) {
        if (!busy.compareAndSet(false,true)) { emit("error","A local operation is running."); return; }
        cancelled = false;
        cancelNative(false);
        worker.execute(() -> {
            String status;
            try { status = task.run(); }
            catch (Exception error) { status = cancelled ? "Stopped" : "Failed: " + error.getMessage(); }
            busy.set(false);
            emit("done",status);
        });
    }

    public final class Bridge {
        @JavascriptInterface public String load(String key) {
            try (Cursor c = db.rawQuery("SELECT data FROM state WHERE id=?", new String[]{key})) {
                return c.moveToFirst() ? c.getString(0) : null;
            }
        }
        @JavascriptInterface public void save(String key, String data) {
            if (key.length() > 80 || data.getBytes(StandardCharsets.UTF_8).length > 1500000) {
                emit("error","Chat storage limit reached. Start another chat."); return;
            }
            if (data.isEmpty()) db.delete("state","id=?",new String[]{key});
            else db.execSQL("INSERT OR REPLACE INTO state VALUES (?,?)",new Object[]{key,data});
        }
        @JavascriptInterface public long available() { return freeMemory(); }
        @JavascriptInterface public int thermal() { return heat(); }
        @JavascriptInterface public String models() {
            JSONArray result = new JSONArray();
            File[] files = library.listFiles();
            if (files != null) for (File file : files) {
                if (!file.getName().matches("[0-9a-f]{64}\\.gguf")) continue;
                String id = file.getName().substring(0,64);
                String name = load(id);
                result.put(new JSONArray().put(id).put(name == null ? id.substring(0,10) : name).put(file.length()));
            }
            return result.toString();
        }
        @JavascriptInterface public void remove(String id) {
            start(() -> {
                if (!model(id).delete()) throw new IOException("Could not remove this model.");
                save(id, "");
                return "Managed copy removed";
            });
        }
        @JavascriptInterface public void pick(boolean document) {
            runOnUiThread(() -> startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), document ? 2 : 1));
        }
        @JavascriptInterface public void download() {
            start(() -> {
                URL url = new URL(STARTER);
                for (int i = 0; i < 5 && !cancelled; ++i) {
                    String host = url.getHost();
                    if (!url.getProtocol().equals("https") || !(host.equals("huggingface.co") || host.endsWith(".hf.co") || host.endsWith(".huggingface.co")))
                        throw new IOException("Unapproved download destination.");
                    HttpURLConnection connection = (HttpURLConnection)url.openConnection();
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(12000);
                    connection.setReadTimeout(15000);
                    try {
                        int code = connection.getResponseCode();
                        if (code == 200) return importModel(connection.getInputStream(), "SmolLM2 135M Instruct", SHA);
                        if (code < 300 || code >= 400) throw new IOException("Download HTTP " + code);
                        url = new URL(url, connection.getHeaderField("Location"));
                    } finally { connection.disconnect(); }
                }
                throw new IOException("Download interrupted.");
            });
        }
        @JavascriptInterface public void stop() { cancelled = true; cancelNative(true); }
        @JavascriptInterface public void generate(String id, String json, boolean continuous) {
            start(() -> {
                File file = model(id);
                if (!file.isFile()) throw new IOException("Select an installed model.");
                if (file.length() + 200_000_000L > freeMemory()) throw new IOException("Close other apps or choose a smaller model.");
                if (heat() >= PowerManager.THERMAL_STATUS_SEVERE) throw new IOException("Let the device cool before generating.");
                JSONArray values = new JSONArray(json);
                if (json.length() > 120000 || values.length() < 2 || values.length() > 64 || values.length() % 2 != 0)
                    throw new IOException("Shorten this conversation.");
                byte[][] input = new byte[values.length()][];
                for (int i=0; i<input.length; ++i) input[i]=values.getString(i).getBytes(StandardCharsets.UTF_8);
                int threads = Math.max(1, Math.min(heat() >= 2 ? 1 : 4, Runtime.getRuntime().availableProcessors()/2));
                return generateNative(file.getAbsolutePath().getBytes(StandardCharsets.UTF_8), input, threads, continuous ? 2048 : 384);
            });
        }
    }

    private String importModel(InputStream stream, String name, String expected) throws Exception {
        File partial = new File(library, "import.partial");
        try (InputStream input = stream) {
            long max = Math.min(library.getUsableSpace()-128_000_000L, expected == null ? 8_000_000_000L : 105454432L);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long size = 0;
            try (FileOutputStream output = new FileOutputStream(partial)) {
                byte[] data = new byte[131072];
                int count;
                while ((count=input.read(data))!=-1) {
                    if (cancelled) return "Stopped";
                    size += count;
                    if (size > max) throw new IOException("Size or storage limit reached.");
                    digest.update(data,0,count);
                    output.write(data,0,count);
                    if ((size >> 22) != ((size-count) >> 22)) emit("progress", (size >> 20)+" MiB copied");
                }
            }
            try (RandomAccessFile header = new RandomAccessFile(partial,"r")) {
                if (size < 1024 || header.readInt()!=0x47475546 || !Arrays.asList(2,3).contains(Integer.reverseBytes(header.readInt())))
                    throw new IOException("Expected GGUF version 2 or 3.");
            }
            StringBuilder hash = new StringBuilder();
            for (byte b: digest.digest()) hash.append(String.format(Locale.ROOT,"%02x",b));
            String id=hash.toString();
            if (expected!=null && !expected.equals(id)) throw new IOException("Checksum failed.");
            File dest=model(id);
            if (!dest.exists() && !partial.renameTo(dest)) throw new IOException("Could not save model.");
            new Bridge().save(id,name);
            emit("selected",id);
            return "Model ready";
        } finally { partial.delete(); }
    }

    @Override protected void onActivityResult(int request,int result,Intent intent) {
        super.onActivityResult(request,result,intent);
        if (result!=RESULT_OK || intent==null || intent.getData()==null) return;
        Uri uri=intent.getData();
        if (!"content".equals(uri.getScheme())) return;
        emit("progress","Reading selected file");
        start(() -> {
            String name="Imported file";
            try (Cursor cursor=getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)) {
                if (cursor!=null && cursor.moveToFirst()) name=cursor.getString(0);
            }
            InputStream stream=getContentResolver().openInputStream(uri);
            if (stream==null) throw new IOException("Could not open selection.");
            if (request==1) return importModel(stream,name,null);
            try (InputStream input=stream) {
                if (!name.matches("(?i).+\\.(txt|md|csv|json|js|py|ts|java|kt|cpp)$")) throw new IOException("Choose text, Markdown, CSV, JSON or code.");
                ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                byte[] data=new byte[8192];
                int count;
                while ((count=input.read(data))!=-1) {
                    if (bytes.size()+count>65536) throw new IOException("Select up to 64 KiB of UTF-8 text.");
                    bytes.write(data,0,count);
                }
                String text=StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString();
                emit("document",new JSONArray().put(name).put(text).toString());
                return "Document attached";
            }
        });
    }
    @Override protected void onStop() { new Bridge().stop(); super.onStop(); }
    @Override protected void onDestroy() {
        new Bridge().stop();
        worker.shutdown();
        web.destroy();
        super.onDestroy();
    }
}
