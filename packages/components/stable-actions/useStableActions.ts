import { type RefObject, useInsertionEffect, useRef, useState } from "react";

type AnyFn = (...args: unknown[]) => unknown;

function sortedKeys(value: object): string {
  return Object.keys(value)
    .toSorted((a, b) => a.localeCompare(b, "en"))
    .join(", ");
}

function createForwarder<T>(latest: RefObject<T>, key: string): AnyFn {
  return (...args) => {
    const fn = latest.current[key as keyof T] as AnyFn;
    return fn(...args);
  };
}

/**
 * Keeps an `XxxActions` object reference stable across renders while always
 * delegating each call to the latest closure from event handlers and effects.
 */
export function useStableActions<
  T extends { readonly [K in keyof T]: (...args: never[]) => unknown },
>(actions: T): T {
  const latest = useRef(actions);
  const [initialKeys] = useState(() => sortedKeys(actions));
  const [stable] = useState(
    () =>
      Object.fromEntries(
        Object.keys(actions).map((key) => [key, createForwarder(latest, key)]),
      ) as unknown as T,
  );

  const currentKeys = sortedKeys(actions);
  if (currentKeys !== initialKeys) {
    throw new Error(
      `useStableActions: action keys changed from [${initialKeys}] to [${currentKeys}]`,
    );
  }

  useInsertionEffect(() => {
    latest.current = actions;
  });

  return stable;
}
