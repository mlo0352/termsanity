import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
export default defineConfig({
  plugins: [
    react(),
    {
      name: "local-bootstrap",
      configureServer(server) {
        server.middlewares.use("/__bootstrap", async (req, res) => {
          if (
            req.headers.origin &&
            req.headers.origin !== "http://127.0.0.1:1420"
          ) {
            res.statusCode = 403;
            res.end();
            return;
          }
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Content-Type", "application/json");
          try {
            res.end(
              await readFile(
                join(
                  process.env.TERMSANITY_DATA ||
                    join(process.env.LOCALAPPDATA || ".", "TermSanity"),
                  "service.json",
                ),
                "utf8",
              ),
            );
          } catch {
            res.statusCode = 503;
            res.end(
              JSON.stringify({ error: "Start the service with npm run dev." }),
            );
          }
        });
      },
    },
  ],
  // Fixture HTML and extracted native runtimes are not application entry points.
  // Scanning/watching them makes dev startup stall as recovery tests accumulate.
  optimizeDeps: { entries: ["index.html"] },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: {
      ignored: [
        "**/.test-data/**",
        "**/src-tauri/target/**",
        "**/runtime/**",
        "**/test-results/**",
      ],
    },
  },
  clearScreen: false,
});
