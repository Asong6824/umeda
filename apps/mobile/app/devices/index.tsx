import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { MobileHome } from '@/session/HomeSurface';
import { SessionHeaderNativeBlur } from '@/session/SessionHeaderNativeControls';
import { useHomeMode } from '@/session/useHomeMode';
import { useOptionalHeaderHeight } from '@/session/useOptionalHeaderHeight';

/** One home, as on desktop: teammates are the section at the top of the task list. */
export default function HomeScreen() {
  const navigation = useHomeMode();
  const headerHeight = useOptionalHeaderHeight();
  const { taskSearch } = useLocalSearchParams<{ taskSearch?: string }>();
  const router = useRouter();
  const clearTaskSearch = useCallback(() => router.setParams({ taskSearch: undefined }), [router]);
  // The teammate section's stored fold is part of the first frame.
  if (!navigation.hydrated) return null;
  return <View style={styles.home}>
    <MobileHome searchRequest={typeof taskSearch === 'string' ? taskSearch : undefined} onSearchOpened={clearTaskSearch} />
    <SessionHeaderNativeBlur height={headerHeight} />
  </View>;
}

const styles = StyleSheet.create({ home: { flex: 1 } });
