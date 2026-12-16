package com.company.officemail;

import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebBackForwardList;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private long lastBackPress = 0L;
    private boolean clearHistoryAfterLogin = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WebView webView = this.bridge.getWebView();
        webView.setWebViewClient(new BridgeWebViewClient(this.bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String current = view.getUrl();
                // Turn external 302 redirects (Keycloak login/logout -> https://localhost/...) into a direct
                // loadUrl so Capacitor's local asset server intercepts it instead of hitting TCP localhost:443.
                if ("https".equals(uri.getScheme())
                        && "localhost".equals(uri.getHost())
                        && (request.isRedirect() || current == null || !current.startsWith("https://localhost"))) {
                    clearHistoryAfterLogin = true;
                    view.loadUrl(uri.toString());
                    return true;
                }
                return super.shouldOverrideUrlLoading(view, request);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (clearHistoryAfterLogin && url != null && url.startsWith("https://localhost")) {
                    view.clearHistory();
                    clearHistoryAfterLogin = false;
                }
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = bridge.getWebView();
                String url = wv.getUrl();
                Uri uri = url != null ? Uri.parse(url) : null;
                String host = uri != null ? uri.getHost() : null;
                String path = uri != null && uri.getPath() != null ? uri.getPath() : "";

                boolean onExternalAuth = !"localhost".equals(host);
                boolean onInboxRoot = "localhost".equals(host)
                        && (path.isEmpty() || "/".equals(path) || "/mail/inbox".equals(path) || "/mail/inbox/".equals(path));

                // On Inbox (root) or on Keycloak login/logout screen: press Back twice to exit
                if (onExternalAuth || onInboxRoot) {
                    promptDoubleBackExit();
                    return;
                }

                // On any sub-page: only goBack if the previous history entry is a clean in-app page
                WebBackForwardList list = wv.copyBackForwardList();
                int idx = list.getCurrentIndex();
                if (idx > 0) {
                    String prev = list.getItemAtIndex(idx - 1).getUrl();
                    if (prev != null
                            && prev.startsWith("https://localhost")
                            && !prev.contains("code=")
                            && !prev.contains("state=")) {
                        wv.goBack();
                        return;
                    }
                }

                // No safe previous page (e.g. deep-linked or right after auth):
                // if on a public page like /forgot-password, double-back to exit; otherwise go to Inbox
                if ("/forgot-password".equals(path) || "/reset-password".equals(path)) {
                    promptDoubleBackExit();
                } else {
                    wv.loadUrl("https://localhost/mail/inbox");
                }
            }
        });
    }

    private void promptDoubleBackExit() {
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 2000L) {
            finish();
        } else {
            lastBackPress = now;
            Toast.makeText(this, "Press back again to exit", Toast.LENGTH_SHORT).show();
        }
    }
}
