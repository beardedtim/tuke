import { TukeStyleProvider } from "@tuke/components";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { makeLiveApiRuntime } from "./api";
import { initFaro } from "./faro";

initFaro();

const runtime = makeLiveApiRuntime();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <TukeStyleProvider>
      <App runtime={runtime} />
    </TukeStyleProvider>
  </StrictMode>,
);
