#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const htmlPath = join(root, "public", "index.html");
const html = readFileSync(htmlPath, "utf8");
const assets = [...html.matchAll(/(?:src|href)="\.\/([\w.-]+\.(?:css|js))(\?v=[0-9a-f]+)?"/g)]
  .map(([, file, q]) => [file, q || ""]);

const hashFiles = [...new Set([...assets.map(([f]) => f), "pyodide-worker.js"])].sort();
const hash = createHash("sha256");
for (const file of hashFiles) {
  hash.update(readFileSync(join(root, "public", file)));
}
const expected = "?v=" + hash.digest("hex").slice(0, 12);

if (process.argv.includes("--check")) {
  const stale = assets.filter(([, q]) => q !== expected);
  if (stale.length > 0) {
    console.error("Stale asset version in public/index.html; expected", expected);
    process.exit(1);
  }
  console.log("Asset versions match:", expected);
} else {
  const updated = html.replace(/((?:src|href)="\.\/[\w.-]+\.(?:css|js))(\?v=[0-9a-f]+)?(?=")/g, "$1" + expected);
  writeFileSync(htmlPath, updated);
  console.log("Updated public/index.html asset versions to:", expected);
}
