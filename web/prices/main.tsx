import "../index.css";
import "../landing/landing.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Prices } from "./Prices";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Prices />
  </StrictMode>,
);
