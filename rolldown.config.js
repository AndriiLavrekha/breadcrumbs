import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "rolldown";

// Plugin checkouts run the committed server without installing npm dependencies.
export default defineConfig({
  input: "src/mcp/runtime.ts",
  platform: "node",
  output: { file: "dist/src/mcp/runtime.js", format: "esm", minify: true },
  plugins: [{
    name: "bundled-licenses",
    generateBundle(_, bundle) {
      const packages = new Set();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          const dir = id.replaceAll("\\", "/").match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
          if (dir) packages.add(dir);
        }
      }
      const notices = [...packages].map((dir) => {
        const { name, version } = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
        const license = readdirSync(dir).find((file) => /^licen[cs]e(?:\..*)?$/i.test(file));
        if (!license) throw new Error(`Missing license for ${name}`);
        return `${name} ${version}\n\n${readFileSync(path.join(dir, license), "utf8").trim()}`;
      });
      this.emitFile({ type: "asset", fileName: "THIRD-PARTY-NOTICES.txt", source: notices.sort().join("\n\n") + "\n" });
    }
  }]
});
