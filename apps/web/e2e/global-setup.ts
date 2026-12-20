import { waitForObservabilityStack } from "./telemetry.ts";

export default async function globalSetup(): Promise<void> {
  await waitForObservabilityStack();
}
