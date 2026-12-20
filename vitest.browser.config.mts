import { availableParallelism } from "node:os";

const MAX_CONCURRENT_FILES = 4;

const maxWorkers = Math.min(
  MAX_CONCURRENT_FILES,
  Math.max(availableParallelism() - 1, 1),
);

export function browserTests<Provider>(provider: Provider) {
  return {
    maxWorkers,
    api: { strictPort: false },
    browser: {
      enabled: true,
      headless: true,
      provider,
      instances: [{ browser: "chromium" as const }],
    },
  };
}
