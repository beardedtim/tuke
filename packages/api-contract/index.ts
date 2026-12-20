import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
} from "effect/http-api";

export const HealthResponse = Schema.Struct({
  status: Schema.Literal("ok"),
});

export class SystemApi extends HttpApiGroup.make("system", { topLevel: true })
  .add(
    HttpApiEndpoint.get("healthy", "/.well-known/healthy", {
      success: HealthResponse,
    }),
  )
  .add(
    HttpApiEndpoint.get("ready", "/.well-known/ready", {
      success: HealthResponse,
      error: HttpApiError.ServiceUnavailable,
    }),
  ) {}

export class Api extends HttpApi.make("tuke-api").add(SystemApi) {}
