/**
 * ============================================================
 * © 2025 Diploy — a brand of Bisht Technologies Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Distributed under the Envato / CodeCanyon License Agreement.
 * Licensed to the purchaser for use as defined by the
 * Envato Market (CodeCanyon) Regular or Extended License.
 *
 * You are NOT permitted to redistribute, resell, sublicense,
 * or share this source code, in whole or in part.
 * Respect the author's rights and Envato licensing terms.
 * ============================================================
 */

import { createRoot } from "react-dom/client";
import React from "react";
import App from "./App";
import "./index.css";
if (process.env.NODE_ENV === "production") {
  console.log = () => {};
  console.error = () => {};
  console.warn = () => {};
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100vh", fontFamily: "sans-serif", color: "#374151" }}>
          <p style={{ fontSize: "1.1rem", marginBottom: "0.75rem" }}>Something went wrong — please refresh the page.</p>
          <button onClick={() => window.location.reload()} style={{ padding: "0.5rem 1.25rem", background: "#2563eb", color: "#fff", border: "none", borderRadius: "6px", cursor: "pointer", fontSize: "0.9rem" }}>
            Refresh
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Keep focused inputs visible above mobile/tablet/touch on-screen keyboards
if (typeof window !== "undefined") {
  const isEditable = (el: EventTarget | null): el is HTMLElement => {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      el.isContentEditable
    );
  };

  const scrollFocusedIntoView = () => {
    const active = document.activeElement;
    if (!isEditable(active)) return;
    window.setTimeout(() => {
      try {
        active.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch {
        active.scrollIntoView(false);
      }
    }, 120);
  };

  if (window.visualViewport) {
    const vv = window.visualViewport;
    let lastHeight = vv.height;
    vv.addEventListener("resize", () => {
      const keyboardHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--keyboard-offset", `${Math.round(keyboardHeight)}px`);
      document.documentElement.classList.toggle("keyboard-open", keyboardHeight > 120);
      if (vv.height < lastHeight - 80) {
        scrollFocusedIntoView();
      }
      lastHeight = vv.height;
    });
  }

  document.addEventListener("focusin", (e) => {
    if (isEditable(e.target) && (window.innerWidth < 1024 || navigator.maxTouchPoints > 0)) {
      scrollFocusedIntoView();
    }
  });
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
