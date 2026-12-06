import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "./compile-rules.js";

const root = repoRoot();
const dist = path.join(root, "dist");
const mode = process.argv[2];

if (mode === "clean") {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
} else if (mode === "copy") {
  for (const file of ["popup.js", "background.js", "cosmetic.js"]) {
    if (!existsSync(path.join(dist, file))) {
      throw new Error(`dist/${file} is missing. Compile src/ before copying the extension files.`);
    }
  }
  const rules = path.join(root, "rules", "rules.json");
  if (!existsSync(rules)) {
    throw new Error("rules/rules.json is missing. Run the compiler before assembling the extension.");
  }
  mkdirSync(path.join(dist, "rules"), { recursive: true });
  mkdirSync(path.join(dist, "icons"), { recursive: true });
  cpSync(path.join(root, "public", "manifest.json"), path.join(dist, "manifest.json"));
  cpSync(path.join(root, "public", "popup.html"), path.join(dist, "popup.html"));
  cpSync(path.join(root, "public", "icons"), path.join(dist, "icons"), { recursive: true });
  const stylesheet = path.join(root, "cosmetic", "hide.css");
  if (!existsSync(stylesheet)) {
    throw new Error("cosmetic/hide.css is missing. Run the cosmetic compiler before assembling the extension.");
  }
  cpSync(rules, path.join(dist, "rules", "rules.json"));
  cpSync(stylesheet, path.join(dist, "hide.css"));
} else {
  throw new Error("Usage: node dist-scripts/assemble.js <clean|copy>");
}
