import type { ApiRuntime } from "./api";
import { AppRoutes } from "./routes";

export interface AppProps {
  readonly runtime: ApiRuntime;
}

export function App({ runtime }: AppProps) {
  return <AppRoutes runtime={runtime} />;
}
