import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from '@/platform/gestureHandler';
import { useReduceMotionEnabled } from '@/hooks/useReduceMotion';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import { motionDuration, motionEasing } from '@/theme';

const SWIPE_TRIGGER_DISTANCE = 72;
const SWIPE_QUICK_DISTANCE = 32;
const SWIPE_TRIGGER_VELOCITY = 450;
const MAX_VISUAL_SHIFT = 160;
const VISUAL_DAMPING = 0.42;

export interface SwipeBackContainerProps {
  /** Whether swipe-right gesture is active. */
  enabled: boolean;
  /** Invoked once when the rightward swipe crosses the distance or velocity threshold. */
  onSwipeBack: () => void;
  /**
   * When omitted, full-screen swipe right works from anywhere on screen (matches iOS 26+ interactive pop).
   * When set (e.g. 28), restricts gesture start to the left screen edge so mid-screen horizontal pan stays free.
   */
  edgeWidth?: number;
  /** Subtle horizontal follow-finger feedback while dragging (default true). */
  visualFeedback?: boolean;
  /** Whether this container claims inner back navigation and suppresses root drawer swipe (default true). */
  claimInnerBack?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: ReactNode;
}

/**
 * Reusable full-screen (or left-edge) rightward swipe gesture wrapper for in-screen drill-downs
 * and embedded WebView readers that do not push a separate native Stack route.
 */
export function SwipeBackContainer({
  enabled,
  onSwipeBack,
  edgeWidth,
  visualFeedback = true,
  claimInnerBack = true,
  style,
  testID,
  children,
}: SwipeBackContainerProps) {
  const navigation = usePrimaryNavigation();
  const reduceMotion = useReduceMotionEnabled();
  const onSwipeBackRef = useRef(onSwipeBack);
  onSwipeBackRef.current = onSwipeBack;
  const translateX = useSharedValue(0);

  useEffect(() => {
    if (!enabled || !claimInnerBack) return;
    return navigation?.registerSwipeBackClaim?.();
  }, [enabled, claimInnerBack, navigation]);

  useEffect(() => {
    if (!enabled) translateX.value = 0;
  }, [enabled, translateX]);

  const fireSwipeBack = () => {
    onSwipeBackRef.current();
  };

  const panGesture = useMemo(() => {
    const animateFeedback = visualFeedback && reduceMotion !== true;
    const base = Gesture.Pan()
      .enabled(enabled)
      .activeOffsetX(20)
      .failOffsetX(-15)
      .failOffsetY([-18, 18]);
    if (edgeWidth !== undefined && edgeWidth > 0) {
      base.hitSlop({ left: 0, width: edgeWidth });
    }
    return base
      .onUpdate((event) => {
        'worklet';
        if (!animateFeedback) return;
        const clamped = Math.max(0, Math.min(MAX_VISUAL_SHIFT, event.translationX * VISUAL_DAMPING));
        translateX.value = clamped;
      })
      .onEnd((event) => {
        'worklet';
        const triggered =
          event.translationX >= SWIPE_TRIGGER_DISTANCE ||
          (event.translationX >= SWIPE_QUICK_DISTANCE && event.velocityX >= SWIPE_TRIGGER_VELOCITY);
        if (triggered) {
          translateX.value = 0;
          runOnJS(fireSwipeBack)();
          return;
        }
        if (animateFeedback && translateX.value !== 0) {
          translateX.value = withTiming(0, {
            duration: motionDuration.fast,
            easing: Easing.bezier(...motionEasing.out),
          });
        } else {
          translateX.value = 0;
        }
      })
      .onFinalize((_event, success) => {
        'worklet';
        if (!success && translateX.value !== 0) {
          if (animateFeedback) {
            translateX.value = withTiming(0, {
              duration: motionDuration.fast,
              easing: Easing.bezier(...motionEasing.out),
            });
          } else {
            translateX.value = 0;
          }
        }
      });
  }, [enabled, edgeWidth, visualFeedback, reduceMotion, translateX]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: translateX.value > 0 ? [{ translateX: translateX.value }] : [],
  }));

  return (
    <GestureDetector gesture={panGesture}>
      <Animated.View style={[styles.fill, style, animatedStyle]} testID={testID}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
