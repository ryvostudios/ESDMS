import { registerSW } from "virtual:pwa-register";
import { setUpdateHandler } from "./pwa-state.js";

// "prompt" update mode: a new service worker waits until the user chooses to
// reload, so an update never interrupts a half-filled form.
const updateServiceWorker = registerSW({
  onNeedRefresh() {
    setUpdateHandler(() => updateServiceWorker(true));
  },
});
