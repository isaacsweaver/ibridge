import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.yarn/**", "**/._*", "**/.DS_Store"],
    globalSetup: ["test/appledouble-global-setup.ts"],
    environment: "node"
  }
})
