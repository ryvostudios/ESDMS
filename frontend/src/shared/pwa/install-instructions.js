// Steps per platform for browsers that don't expose a programmatic prompt
// (Safari, iOS/iPadOS, Firefox) or when Chromium hasn't offered one.
export const INSTALL_INSTRUCTIONS = {
  ios: {
    title: "Install on iPhone",
    steps: [
      "Open ESDMS in Safari (Chrome and Edge also work on iOS 16.4 or later).",
      "Tap the Share button (the square with an upward arrow).",
      "Scroll down and choose “Add to Home Screen”.",
      "If you see “Open as Web App”, leave it on, then tap “Add”.",
    ],
  },
  ipados: {
    title: "Install on iPad",
    steps: [
      "Open ESDMS in Safari (Chrome and Edge also work on iPadOS 16.4 or later).",
      "Tap the Share button next to the address bar.",
      "Choose “Add to Home Screen”.",
      "If you see “Open as Web App”, leave it on, then tap “Add”.",
    ],
  },
  android: {
    title: "Install on Android",
    steps: [
      "Open the browser menu (⋮).",
      "Tap “Install app” or “Add to Home screen”.",
      "Confirm by tapping “Install”.",
    ],
  },
  chromium: {
    title: "Install in Chrome",
    steps: [
      "Click the install icon at the right end of the address bar, if shown.",
      "Or open the menu (⋮) → “Cast, save, and share” → “Install page as app…”.",
      "Confirm by clicking “Install”.",
    ],
  },
  edge: {
    title: "Install in Microsoft Edge",
    steps: [
      "Click the “App available” icon in the address bar, if shown.",
      "Or open the menu (…) → “Apps” → “Install this site as an app”.",
      "Confirm by clicking “Install”.",
    ],
  },
  "macos-safari": {
    title: "Install in Safari on Mac",
    steps: [
      "Requires Safari 17 or later (macOS Sonoma or newer).",
      "Choose File → “Add to Dock” (or Share → “Add to Dock”).",
      "Click “Add”. ESDMS then opens from the Dock or Launchpad.",
    ],
  },
  firefox: {
    title: "Firefox can't install ESDMS",
    steps: [
      "Firefox on desktop doesn't support installing web apps.",
      "Open ESDMS in Chrome, Edge or Safari, then choose Install ESDMS there.",
    ],
  },
  other: {
    title: "Install ESDMS",
    steps: [
      "Look for “Install app” or “Add to Home Screen” in your browser's menu.",
      "If your browser has neither option, open ESDMS in Chrome, Edge or Safari.",
    ],
  },
};
