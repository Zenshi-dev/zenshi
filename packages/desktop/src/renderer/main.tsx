import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./styles/design-tokens.css";
import { App } from "./App.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary fallbackVariant="page">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
