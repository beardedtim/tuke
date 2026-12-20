import { TukeStyleProvider } from "@tuke/components";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initFaro } from "./faro";

initFaro();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <TukeStyleProvider>
      <App />
    </TukeStyleProvider>
  </StrictMode>,
);
