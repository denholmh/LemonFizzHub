import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Loading, Muted, styles } from '../../components/ui';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';

/** Opened by the emailed link via iOS universal links / Android app links. */
export default function VerifyLink() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const { setUser } = useSession();
  const [failed, setFailed] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    if (!token) {
      setFailed(true);
      return;
    }
    started.current = true;
    api.auth
      .verifyToken(token)
      .then((result) => {
        setUser(result.user);
        router.replace('/');
      })
      .catch(() => setFailed(true));
  }, [token, setUser]);

  if (!failed) return <Loading />;
  return (
    <SafeAreaView style={styles.screen}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16 }}>
        <Text accessibilityRole="header" style={styles.heading}>
          That link has expired
        </Text>
        <Muted>Sign-in links work once and expire after 15 minutes.</Muted>
        <Button label="Get a new link" onPress={() => router.replace('/sign-in')} />
      </View>
    </SafeAreaView>
  );
}
