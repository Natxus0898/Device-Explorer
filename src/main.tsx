import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// Reveal window right after first paint so there is zero white-screen flash
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    void getCurrentWindow().show().catch(() => {});
  });
});
