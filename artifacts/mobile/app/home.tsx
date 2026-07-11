import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import { Redirect, useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewNavigation } from "react-native-webview";

import { SITE_URL } from "@/constants/config";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";

// Injected into the site to detect a web-side logout so the native shell can
// clear its stored token and return to the login screen. Only fires when the
// login screen is visible AND there is no stored token, so the initial
// token-handoff never triggers a false logout.
const INJECTED = `
(function(){
  function ping(){
    try{
      var ls = document.getElementById('login-screen');
      var visible = ls && getComputedStyle(ls).display !== 'none';
      var hasToken = !!localStorage.getItem('b2b_token');
      if (visible && !hasToken && window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage('logout');
      }
    }catch(e){}
  }
  setInterval(ping, 1500);
})();
true;
`;

export default function HomeScreen() {
  const { token, logout } = useAuth();
  const c = useColors();
  const insets = useSafeAreaInsets();

  const webRef = useRef<WebView>(null);
  const canGoBack = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (canGoBack.current) {
          webRef.current?.goBack();
          return true;
        }
        return false;
      });
      return () => sub.remove();
    }, []),
  );

  if (!token) return <Redirect href="/" />;

  const uri = `${SITE_URL}/#access_token=${encodeURIComponent(token)}`;

  const onNav = (nav: WebViewNavigation) => {
    canGoBack.current = nav.canGoBack;
  };

  const onShouldStart = (req: { url: string }): boolean => {
    const url = req.url;
    if (
      url.startsWith(SITE_URL) ||
      url.startsWith("about:") ||
      url.startsWith("data:")
    ) {
      return true;
    }
    if (/^https?:/i.test(url)) {
      void Linking.openURL(url).catch(() => {});
      return false;
    }
    if (/^(mailto:|tel:|whatsapp:|sms:)/i.test(url)) {
      void Linking.openURL(url).catch(() => {});
      return false;
    }
    return true;
  };

  const reload = () => {
    setError(false);
    setLoading(true);
    webRef.current?.reload();
  };

  return (
    <View
      style={{ flex: 1, backgroundColor: c.background, paddingTop: insets.top }}
    >
      <StatusBar style="light" />
      {error ? (
        <View style={styles.center}>
          <Ionicons
            name="cloud-offline-outline"
            size={52}
            color={c.mutedForeground}
          />
          <Text style={[styles.errTitle, { color: c.foreground }]}>
            Não foi possível carregar
          </Text>
          <Text style={[styles.errMsg, { color: c.mutedForeground }]}>
            Verifique sua conexão e tente novamente.
          </Text>
          <Pressable
            onPress={reload}
            style={[styles.retry, { backgroundColor: c.primary }]}
          >
            <Text style={[styles.retryText, { color: c.primaryForeground }]}>
              Tentar novamente
            </Text>
          </Pressable>
          <Pressable onPress={logout} style={styles.logoutLink} hitSlop={10}>
            <Text style={[styles.logoutText, { color: c.mutedForeground }]}>
              Sair da conta
            </Text>
          </Pressable>
        </View>
      ) : (
        <>
          <WebView
            ref={webRef}
            source={{ uri }}
            originWhitelist={["*"]}
            onNavigationStateChange={onNav}
            onShouldStartLoadWithRequest={onShouldStart}
            onLoadEnd={() => setLoading(false)}
            onError={() => {
              setError(true);
              setLoading(false);
            }}
            onMessage={(e) => {
              if (e.nativeEvent.data === "logout") void logout();
            }}
            injectedJavaScript={INJECTED}
            domStorageEnabled
            javaScriptEnabled
            allowsBackForwardNavigationGestures
            pullToRefreshEnabled
            style={{ flex: 1, backgroundColor: c.background }}
          />
          {loading ? (
            <View
              style={[styles.loadingOverlay, { backgroundColor: c.background }]}
            >
              <ActivityIndicator size="large" color={c.primary} />
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    gap: 8,
  },
  errTitle: { marginTop: 8, fontSize: 18, fontFamily: "Inter_600SemiBold" },
  errMsg: { fontSize: 14, textAlign: "center", fontFamily: "Inter_400Regular" },
  retry: {
    marginTop: 16,
    paddingHorizontal: 24,
    height: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  retryText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  logoutLink: { marginTop: 14, padding: 8 },
  logoutText: { fontSize: 14, fontFamily: "Inter_500Medium" },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});
