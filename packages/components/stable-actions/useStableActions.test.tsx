import { describe, expect, it } from "vitest";
import { renderHook } from "vitest-browser-react";
import { useStableActions } from "./useStableActions";

interface AssistantActions {
  readonly send: (prompt: string) => string;
}

describe("useStableActions", () => {
  it("preserves object identity across renders while invoking the latest closure", async () => {
    const recorded: string[] = [];
    const hook = await renderHook(
      (prefix?: string) => {
        const tag = prefix ?? "v1";
        const actions: AssistantActions = {
          send: (prompt) => {
            const msg = `${tag}:${prompt}`;
            recorded.push(msg);
            return msg;
          },
        };
        return useStableActions(actions);
      },
      { initialProps: "v1" },
    );

    const initialRef = hook.result.current;
    await hook.rerender("v2");

    expect(hook.result.current).toBe(initialRef);
    expect(initialRef.send("hello")).toBe("v2:hello");
    expect(recorded).toEqual(["v2:hello"]);
  });

  it("throws when the set of action keys changes between renders", async () => {
    type DynamicActions = Readonly<Record<string, () => void>>;
    const noop = () => undefined;

    const hook = await renderHook<DynamicActions, DynamicActions>(
      (actions) => useStableActions(actions ?? {}),
      { initialProps: { send: noop, stop: noop } },
    );

    await expect(
      hook.rerender({ retry: noop, send: noop, stop: noop }),
    ).rejects.toThrow(
      "useStableActions: action keys changed from [send, stop] to [retry, send, stop]",
    );
  });
});
