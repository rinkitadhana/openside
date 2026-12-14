import path from "node:path";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";

import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [react(), cloudflare()],
  server: {
    port: 3000,
    strictPort: true,
    // The dev server only serves files inside web/ by default; the editor also
    // imports core/src/editor-shared.
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        path.resolve(__dirname, "../CHANGELOG.md"),
        path.resolve(__dirname, "../core/src/editor-shared"),
      ],
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Editor document model + layout math, shared with the export renderer
      // in core (it compiles there unchanged).
      "@editor-shared": path.resolve(__dirname, "../core/src/editor-shared"),
    },
  },
});
