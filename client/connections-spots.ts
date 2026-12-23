import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ScrollView, View } from "react-native";
import { sameData } from "../shared/same-data";
import { kept, type Place } from "./connections-place";

/*
 * What the Connections page measures of itself: where the rows and the card of its picture stand, for the curves between
 * them, and whether the chosen line of its list is in sight. What is made of the numbers is worked out in
 * `client/connections-place.ts`.
 */

const nothing = () => undefined;

/** What a view takes to be measured: its place is known by a key. */
export interface Mark {
  ref(view: View | null): void;
  onLayout(): void;
}

/**
 * Where the marked views stand in `frame`, by key. They are measured after every drawing and whenever one of them
 * changes its size: a row that only moves, since one above it grew, says nothing of itself. Never while a view is
 * scrolled, as the frame moves with what is in it.
 */
export function useSpots(): {
  frame: RefObject<View | null>;
  spots: Readonly<Record<string, Place>>;
  mark(key: string): Mark;
} {
  const frame = useRef<View>(null);
  const views = useRef(new Map<string, View>());
  const [spots, setSpots] = useState<Readonly<Record<string, Place>>>({});
  const waiting = useRef(false);
  const measure = useCallback(() => {
    if (waiting.current) return;
    waiting.current = true;
    // Once for all that changed at a time, after it is drawn.
    setTimeout(() => {
      waiting.current = false;
      const within = frame.current;
      const marked = [...views.current];
      if (within === null) return;
      const found: Record<string, Place> = {};
      let left = marked.length;
      const answered = () => {
        left -= 1;
        if (left === 0) setSpots((held) => (sameData(held, found) ? held : found));
      };
      for (const [key, view] of marked)
        view.measureLayout(
          within,
          (x, y, width, height) => {
            found[key] = { x, y, width, height };
            answered();
          },
          answered,
        );
    }, 0);
  }, []);
  useEffect(measure);
  const mark = (key: string): Mark => ({
    ref: (view) => {
      if (view === null) views.current.delete(key);
      else views.current.set(key, view);
    },
    onLayout: measure,
  });
  return { frame, spots, mark };
}

/** What is scrolled begins at its top again whenever `chosen` changes: another thing's picture. */
export function useFromTop(chosen: string): RefObject<ScrollView | null> {
  const view = useRef<ScrollView>(null);
  useEffect(() => view.current?.scrollTo({ y: 0, animated: false }), [chosen]);
  return view;
}

/**
 * Keeps the chosen line of a list in sight: whenever `chosen` changes the list scrolls to it, as little as it can, since
 * what is chosen beside the list may stand far down in it. A list that was away (`shown`) stands where it stood, and its
 * chosen line has the focus: whoever comes back goes on from there. A list drawn anew, since the page is divided another
 * way, begins at its top and scrolls to the line too.
 */
export function useKeptInSight(
  chosen: string,
  shown: boolean,
): {
  list: Pick<React.ComponentProps<typeof ScrollView>, "onScroll" | "onLayout" | "scrollEventThrottle"> & {
    ref: RefObject<ScrollView | null>;
  };
  content: RefObject<View | null>;
  line: RefObject<View | null>;
} {
  const list = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const line = useRef<View>(null);
  const seen = useRef<{ of: ScrollView | null; y: number; height: number }>({ of: null, y: 0, height: 0 });
  const away = useRef(false);
  // Before a list's height is known nothing can be said to be in sight: none of the lists drawn so far, counted.
  const [laid, setLaid] = useState(0);
  useEffect(() => {
    if (!shown) away.current = true;
    if (!shown || laid === 0 || content.current === null) return;
    const back = away.current;
    away.current = false;
    line.current?.measureLayout(
      content.current,
      (_x, y, _width, height) => {
        const to = kept({ y, height }, seen.current) ?? (back ? seen.current.y : null);
        if (to !== null) list.current?.scrollTo({ y: to, animated: false });
        if (back) line.current?.focus();
      },
      nothing,
    );
  }, [chosen, shown, laid]);
  return {
    list: {
      ref: list,
      onScroll: (event) => (seen.current.y = event.nativeEvent.contentOffset.y),
      onLayout: (event) => {
        const { height } = event.nativeEvent.layout;
        // One that is away has none; it stands as high as before when it is back.
        if (height === 0) return;
        const drawnAnew = seen.current.of !== list.current;
        seen.current = { of: list.current, y: drawnAnew ? 0 : seen.current.y, height };
        if (drawnAnew) setLaid((n) => n + 1);
      },
      scrollEventThrottle: 100,
    },
    content,
    line,
  };
}
