import { ApiError } from '@lemonfizz/client';
import { colors, emailSchema, LOGIN_CODE_LENGTH } from '@lemonfizz/shared';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Field, Muted, styles } from '../components/ui';
import { api } from '../lib/api';
import { useSession } from '../lib/session';

/**
 * Passwordless sign-in. We email a link (opens the app directly on this phone) and a
 * 6-digit code (for when the email is read on another device).
 */
export default function SignIn() {
  const { setUser } = useSession();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sendLink() {
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setError('Enter the email address you use with Lemon Fizz.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.auth.requestMagicLink(parsed.data);
      setEmail(parsed.data);
      setStep('code');
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? 'Too many attempts. Please wait a few minutes and try again.'
          : 'We could not reach Lemon Fizz Hub. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.auth.verifyCode(email, code.trim());
      setUser(result.user);
    } catch {
      setError('That code did not work. Check the latest email, or send a new one.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24, gap: 24 }}>
          <View style={{ gap: 8 }}>
            <Text accessibilityRole="header" style={{ fontSize: 32, fontWeight: '800', color: colors.ink }}>
              Lemon Fizz Hub
            </Text>
            <Muted>Shifts, messages and everything for the shops in one place.</Muted>
          </View>

          {step === 'email' ? (
            <View style={{ gap: 16 }}>
              <Field
                label="Email address"
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                textContentType="emailAddress"
                returnKeyType="send"
                onSubmitEditing={sendLink}
                error={error}
              />
              <Button label="Email me a sign-in link" onPress={sendLink} busy={busy} />
            </View>
          ) : (
            <View style={{ gap: 16 }}>
              <Text style={{ fontSize: 17, color: colors.ink }} accessibilityLiveRegion="polite">
                If {email} has an account, we've sent a sign-in link. Open it on this phone, or enter the{' '}
                {LOGIN_CODE_LENGTH}-digit code from the email.
              </Text>
              <Field
                label="Sign-in code"
                value={code}
                onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, LOGIN_CODE_LENGTH))}
                keyboardType="number-pad"
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                maxLength={LOGIN_CODE_LENGTH}
                returnKeyType="done"
                onSubmitEditing={verify}
                error={error}
              />
              <Button
                label="Sign in"
                onPress={verify}
                busy={busy}
                disabled={code.length !== LOGIN_CODE_LENGTH}
              />
              <Button
                label="Use a different email"
                variant="secondary"
                onPress={() => {
                  setStep('email');
                  setCode('');
                  setError(null);
                }}
              />
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
