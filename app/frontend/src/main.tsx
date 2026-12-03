import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./styles/mage-tower/theme.css"
import "./styles/mage-tower/workbench.css"
import "./styles/mage-tower/reading.css"
import "./styles/mage-tower/navigation.css"
import "./styles/mage-tower/assistant.css"
import "./styles/wiki.css"
import "./styles/editor.css"
import "./styles/mage-tower/live.css"
import "./styles/collaboration.css"
import App from "./App.tsx"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
