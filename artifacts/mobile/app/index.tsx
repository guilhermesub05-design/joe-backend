import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { Redirect } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { APP_NAME } from "@/constants/config";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";

type Mode = "login" | "signup";

export default function LoginScreen() {
  const { token, loading, signingIn, login, signup } = useAuth();
  const c = useColors();
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<Mode>("login");
  const [company, setCompany] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: c.background }]}>
        <ActivityIndicator size="large" color={c.primary} />
      </View>
    );
  }

  if (token) return <Redirect href="/home" />;

  const isSignup = mode === "signup";

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    void Haptics.selectionAsync().catch(() => {});
  };

  const onSubmit = async () => {
    if (isSignup) {
      if (!company.trim() || !name.trim() || !email.trim() || !password) {
        setError("Preencha todos os campos.");
        return;
      }
      if (password.length < 6) {
        setError("A senha deve ter pelo menos 6 caracteres.");
        return;
      }
    } else if (!email.trim() || !password) {
      setError("Informe e-mail e senha.");
      return;
    }
    setError(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const r = isSignup
      ? await signup({
          company: company.trim(),
          name: name.trim(),
          email: email.trim(),
          password,
        })
      : await login(email.trim(), password);
    if (!r.ok) {
      setError(r.error ?? (isSignup ? "Falha no cadastro." : "Falha no login."));
      void Haptics.notificationAsync(
        Haptics.NotificationFeedbackType.Error,
      ).catch(() => {});
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <StatusBar style="light" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={[
            styles.scroll,
            {
              paddingTop: insets.top + 48,
              paddingBottom: insets.bottom + 24,
            },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.logoWrap, { borderColor: c.border }]}>
            <Image
              source={require("@/assets/images/icon.png")}
              style={styles.logo}
              contentFit="cover"
            />
          </View>
          <Text style={[styles.title, { color: c.foreground }]}>
            {APP_NAME}
          </Text>
          <Text style={[styles.subtitle, { color: c.mutedForeground }]}>
            Inteligência comercial
          </Text>

          <View style={{ height: 32 }} />

          {isSignup ? (
            <>
              <Text style={[styles.label, { color: c.foreground }]}>
                Nome da empresa
              </Text>
              <View
                style={[
                  styles.inputWrap,
                  { borderColor: c.border, backgroundColor: c.card },
                ]}
              >
                <Ionicons
                  name="business-outline"
                  size={20}
                  color={c.mutedForeground}
                />
                <TextInput
                  value={company}
                  onChangeText={setCompany}
                  placeholder="Sua empresa"
                  placeholderTextColor={c.mutedForeground}
                  autoCapitalize="words"
                  style={[styles.input, { color: c.foreground }]}
                />
              </View>

              <View style={{ height: 16 }} />

              <Text style={[styles.label, { color: c.foreground }]}>
                Nome completo
              </Text>
              <View
                style={[
                  styles.inputWrap,
                  { borderColor: c.border, backgroundColor: c.card },
                ]}
              >
                <Ionicons
                  name="person-outline"
                  size={20}
                  color={c.mutedForeground}
                />
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder="Seu nome"
                  placeholderTextColor={c.mutedForeground}
                  autoCapitalize="words"
                  style={[styles.input, { color: c.foreground }]}
                />
              </View>

              <View style={{ height: 16 }} />
            </>
          ) : null}

          <Text style={[styles.label, { color: c.foreground }]}>E-mail</Text>
          <View
            style={[
              styles.inputWrap,
              { borderColor: c.border, backgroundColor: c.card },
            ]}
          >
            <Ionicons name="mail-outline" size={20} color={c.mutedForeground} />
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="voce@empresa.com"
              placeholderTextColor={c.mutedForeground}
              autoCapitalize="none"
              keyboardType="email-address"
              autoCorrect={false}
              style={[styles.input, { color: c.foreground }]}
            />
          </View>

          <View style={{ height: 16 }} />

          <Text style={[styles.label, { color: c.foreground }]}>Senha</Text>
          <View
            style={[
              styles.inputWrap,
              { borderColor: c.border, backgroundColor: c.card },
            ]}
          >
            <Ionicons
              name="lock-closed-outline"
              size={20}
              color={c.mutedForeground}
            />
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder={isSignup ? "Mínimo 6 caracteres" : "Sua senha"}
              placeholderTextColor={c.mutedForeground}
              secureTextEntry={!showPass}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { color: c.foreground }]}
              onSubmitEditing={onSubmit}
              returnKeyType="go"
            />
            <Pressable onPress={() => setShowPass((s) => !s)} hitSlop={10}>
              <Ionicons
                name={showPass ? "eye-off-outline" : "eye-outline"}
                size={20}
                color={c.mutedForeground}
              />
            </Pressable>
          </View>

          {error ? (
            <View style={styles.errorRow}>
              <Ionicons name="alert-circle" size={16} color={c.destructive} />
              <Text style={[styles.errorText, { color: c.destructive }]}>
                {error}
              </Text>
            </View>
          ) : null}

          <View style={{ height: 28 }} />

          <Pressable
            onPress={onSubmit}
            disabled={signingIn}
            style={({ pressed }) => [
              styles.button,
              {
                backgroundColor: c.primary,
                opacity: signingIn ? 0.7 : pressed ? 0.9 : 1,
              },
            ]}
          >
            {signingIn ? (
              <ActivityIndicator color={c.primaryForeground} />
            ) : (
              <Text style={[styles.buttonText, { color: c.primaryForeground }]}>
                {isSignup ? "Criar conta" : "Entrar"}
              </Text>
            )}
          </Pressable>

          <View style={styles.switchRow}>
            <Text style={[styles.switchText, { color: c.mutedForeground }]}>
              {isSignup ? "Já tem conta?" : "Não tem conta?"}
            </Text>
            <Pressable
              onPress={() => switchMode(isSignup ? "login" : "signup")}
              hitSlop={10}
            >
              <Text style={[styles.switchLink, { color: c.primary }]}>
                {isSignup ? "Fazer login" : "Criar conta"}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  scroll: { paddingHorizontal: 24, flexGrow: 1 },
  logoWrap: {
    alignSelf: "center",
    width: 88,
    height: 88,
    borderRadius: 22,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  logo: { width: "100%", height: "100%" },
  title: {
    marginTop: 20,
    fontSize: 28,
    textAlign: "center",
    fontFamily: "Inter_700Bold",
  },
  subtitle: {
    marginTop: 6,
    fontSize: 15,
    textAlign: "center",
    fontFamily: "Inter_400Regular",
  },
  label: {
    marginBottom: 8,
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  inputWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 52,
  },
  input: { flex: 1, fontSize: 16, fontFamily: "Inter_400Regular", height: "100%" },
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 14,
  },
  errorText: { fontSize: 13, fontFamily: "Inter_500Medium", flex: 1 },
  button: {
    height: 54,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  switchRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
    marginTop: 22,
  },
  switchText: { fontSize: 14, fontFamily: "Inter_400Regular" },
  switchLink: { fontSize: 14, fontFamily: "Inter_700Bold" },
});
