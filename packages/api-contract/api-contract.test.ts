import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Api, HealthResponse } from "./index";

describe("@tuke/api-contract", () => {
  it.effect.prop(
    "round-trips HealthResponse through encode and decode",
    [HealthResponse],
    ([value]) =>
      Effect.gen(function* () {
        const encoded = yield* Schema.encodeEffect(HealthResponse)(value);
        const decoded =
          yield* Schema.decodeUnknownEffect(HealthResponse)(encoded);
        assert.deepStrictEqual(decoded, value);
      }),
  );

  it.effect(
    "rejects invalid HealthResponse payloads in the error channel",
    () =>
      Effect.gen(function* () {
        const error = yield* Schema.decodeUnknownEffect(HealthResponse)({
          status: "degraded",
        }).pipe(Effect.flip);
        assert.strictEqual(error._tag, "SchemaError");
      }),
  );

  it("declares the system health and readiness endpoints on Api", () => {
    const systemGroup = Api.groups.system;
    assert.isDefined(systemGroup);
    assert.strictEqual(
      systemGroup.endpoints.healthy.path,
      "/.well-known/healthy",
    );
    assert.strictEqual(systemGroup.endpoints.ready.path, "/.well-known/ready");
  });
});
