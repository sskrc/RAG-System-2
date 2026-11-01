import { defineConfig } from 'vitest/config'

// Separate from vite.config.ts on purpose: that config carries the dev proxy,
// DICOM worker plugins and asset copying, none of which a unit test run needs.
export default defineConfig({
  test: {
    // Node environment only. The suite covers pure logic (URL building, file
    // type resolution, geometry, OCR normalization, shortcut dispatch); add a
    // jsdom-scoped project if component tests are introduced.
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'preview-runtime/**/*.{test,spec}.{ts,tsx}'],
    globals: false,
    // The app's keyboard table, as main.tsx has it before the first render: a component that asks for the
    // explorer's, the preview's or the player's scope is drawn with those scopes known.
    setupFiles: ['./src/shortcuts/appShortcuts.ts'],
  },
})
