import type { Api } from "@tuke/api-contract";
import { Effect } from "effect";
import type { HttpApiClient } from "effect/http-api";
import { useEffect, useRef } from "react";
import { ApiClient, type ApiRuntime } from "../api";

type TukeHttpClient = HttpApiClient.ForApi<typeof Api>;

export interface CollectionRouteSyncOptions<
  Summary extends { readonly id: string },
  Detail extends { readonly id: string },
> {
  readonly runtime: ApiRuntime;
  readonly routeId: string | null;
  readonly activeId: string | null;
  readonly loadList: (
    client: TukeHttpClient,
  ) => Effect.Effect<ReadonlyArray<Summary>, unknown>;
  readonly loadDetail: (
    client: TukeHttpClient,
    id: string,
  ) => Effect.Effect<Detail, unknown>;
  readonly onBootstrapped: (result: {
    readonly items: ReadonlyArray<Summary>;
    readonly activeDetail: Detail | null;
  }) => void;
  readonly onBootstrapFailed: () => void;
  readonly onDetailLoaded: (detail: Detail) => void;
  readonly onDetailFailed: () => void;
  readonly onUnmount?: () => void;
}

export function useCollectionRouteSync<
  Summary extends { readonly id: string },
  Detail extends { readonly id: string },
>({
  runtime,
  routeId,
  activeId,
  loadList,
  loadDetail,
  onBootstrapped,
  onBootstrapFailed,
  onDetailLoaded,
  onDetailFailed,
  onUnmount,
}: CollectionRouteSyncOptions<Summary, Detail>): void {
  const bootstrappedRef = useRef(false);
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;

  const callbacksRef = useRef({
    loadList,
    loadDetail,
    onBootstrapped,
    onBootstrapFailed,
    onDetailLoaded,
    onDetailFailed,
    onUnmount,
  });
  callbacksRef.current = {
    loadList,
    loadDetail,
    onBootstrapped,
    onBootstrapFailed,
    onDetailLoaded,
    onDetailFailed,
    onUnmount,
  };

  useEffect(() => {
    if (bootstrappedRef.current) {
      return;
    }
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) =>
          Effect.gen(function* () {
            const items = yield* callbacksRef.current.loadList(client);
            const preferredId =
              routeId && items.some((entry) => entry.id === routeId)
                ? routeId
                : (items[0]?.id ?? null);
            const activeDetail = preferredId
              ? yield* callbacksRef.current.loadDetail(client, preferredId)
              : null;
            return { items, activeDetail };
          }),
        ),
        { signal: controller.signal },
      )
      .then(
        (result) => {
          bootstrappedRef.current = true;
          callbacksRef.current.onBootstrapped(result);
        },
        () => {
          if (!controller.signal.aborted) {
            callbacksRef.current.onBootstrapFailed();
          }
        },
      );

    return () => {
      controller.abort();
    };
  }, [runtime, routeId]);

  useEffect(() => {
    if (
      !bootstrappedRef.current ||
      !routeId ||
      routeId === activeIdRef.current
    ) {
      return;
    }
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) =>
          callbacksRef.current.loadDetail(client, routeId),
        ),
        { signal: controller.signal },
      )
      .then(
        (detail) => {
          callbacksRef.current.onDetailLoaded(detail);
        },
        () => {
          if (!controller.signal.aborted) {
            callbacksRef.current.onDetailFailed();
          }
        },
      );

    return () => {
      controller.abort();
    };
  }, [runtime, routeId]);

  useEffect(() => {
    return () => {
      callbacksRef.current.onUnmount?.();
    };
  }, []);
}
