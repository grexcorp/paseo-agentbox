import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, type ViewProps, type ViewStyle } from "react-native";
import { glideFrom, motionEasing, partLook } from "./motion";

/*
 * The one place that moves a value on the screen (invariant L11): a part that opens and closes (SoftPart), a value
 * that glides between 0 and 1 (useGlide) and a view that fades with it (GlideView), with client/motion.ts's length and
 * curve. Under Reduce Motion nothing moves. The only file that takes Animated (the import allowlist, L12).
 */

/** Reduce Motion, read once for every user of the hook; true until the system answers, so nothing moves before. */
const reduceMotion = (() => {
  let reduced = true;
  let started = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (next === reduced) return;
    reduced = next;
    for (const listener of listeners) listener();
  };
  const start = () => {
    if (started) return;
    started = true;
    AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    AccessibilityInfo.isReduceMotionEnabled().then(set, () => set(false));
  };
  return {
    subscribe(listener: () => void) {
      start();
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => reduced,
  };
})();

/** Whether the system's Reduce Motion is on: then every move takes 0 ms. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(reduceMotion.subscribe, reduceMotion.get, reduceMotion.get);
}

/**
 * A value that glides to `target` (0 or 1) whenever it changes, from where it stands; at once when `still` or under
 * Reduce Motion. `moving` is true from the render where `target` changes until the value stands at it.
 */
export function useGlide(target: 0 | 1, still = false): { value: Animated.Value; moving: boolean } {
  const value = useRef<Animated.Value | null>(null);
  value.current ??= new Animated.Value(target);
  const glide = value.current;
  const reduced = useReduceMotion();
  const [rest, setRest] = useState<number | null>(target);
  const moving = !(reduced || still) && rest !== target;
  useLayoutEffect(() => {
    let now = target as number;
    glide.stopAnimation((stands) => {
      now = stands;
    });
    const move = glideFrom(now, target, reduced || still);
    if (move === null) {
      setRest(target);
      return;
    }
    setRest(null);
    Animated.timing(glide, {
      toValue: move.toValue,
      duration: move.duration,
      easing: motionEasing,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished) setRest(target);
    });
  }, [glide, target, reduced, still]);
  useEffect(() => () => glide.stopAnimation(), [glide]);
  return { value: glide, moving };
}

/** What useGlide hands a screen: the value and whether it moves. */
export type Glide = ReturnType<typeof useGlide>;

/**
 * A view whose opacity follows `glide`: `fade[0]` where the glide stands at 0, `fade[1]` at 1, in between on the way.
 */
export function GlideView({
  glide,
  fade = [0, 1],
  style,
  ...view
}: Omit<ViewProps, "style"> & { glide: Glide; fade?: readonly [number, number]; style?: ViewStyle }) {
  return (
    <Animated.View
      {...view}
      style={{ ...style, opacity: glide.value.interpolate({ inputRange: [0, 1], outputRange: [...fade] }) }}
    />
  );
}

/**
 * A part that opens and closes softly: its height follows the content (and so the Interface size) and the content
 * fades. At rest it is drawn as without a move: open with no height or opacity set, closed not at all. On its way
 * closed it is neither reached nor read. The spacing to what stands above belongs inside the part, not in a gap.
 */
export function SoftPart({ open, still = false, children }: { open: boolean; still?: boolean; children: ReactNode }) {
  const glide = useGlide(open ? 1 : 0, still);
  const [height, setHeight] = useState(0);
  const look = partLook(open, glide.moving);
  if (look.kind === "none") return null;
  const moving = look.kind === "moving";
  const hidden = moving && look.hidden;
  return (
    <Animated.View
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      aria-hidden={hidden}
      style={
        moving
          ? {
              height: glide.value.interpolate({ inputRange: [0, 1], outputRange: [0, height] }),
              overflow: "hidden",
              pointerEvents: hidden ? "none" : "auto",
            }
          : undefined
      }
    >
      <Animated.View
        onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        style={moving ? { opacity: glide.value } : undefined}
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
}
