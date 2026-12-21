import {LanguageProvider} from "./language.tsx"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import "./styles/workbench.css"
import "./styles/reading.css"
import "./styles/navigation.css"
import "./styles/assistant.css"
import "./styles/ideation.css"
import App from "./App.tsx"
import { VersionNotice } from "./components/version-notice"

// A click may move focus programmatically. Keep the ring for keyboard navigation.
document.addEventListener("pointerdown", () => document.documentElement.setAttribute("data-pointer", ""), true)
document.addEventListener("keydown", event => {
  if (!["Alt", "Control", "Meta", "Shift"].includes(event.key)) document.documentElement.removeAttribute("data-pointer")
}, true)

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LanguageProvider><App /></LanguageProvider>
    <VersionNotice />
  </StrictMode>
)
