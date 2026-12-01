import { defineConfig } from "tsup";

/**
 * Bundles the `glassray` CLI into a single executable `dist/bin.js`. The package
 * is intentionally self-contained (zero runtime dependencies), so this config
 * carries no `noExternal` — there is nothing external to inline. tsup
 * detects the entry's `#!/usr/bin/env node` shebang and marks the output
 * executable.
 */
export default defineConfig({
  entry: ["src/bin.ts"],
  format: ["esm"],
  target: "node20",
  platform: "node",
  clean: true,
  sourcemap: true,
});
