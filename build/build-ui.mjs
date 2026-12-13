import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const templatePath = path.join(PLUGIN_ROOT, "src", "ui", "index.html");
const cssPath = path.join(PLUGIN_ROOT, "src", "ui", "style.css");
const entryPath = path.join(PLUGIN_ROOT, "src", "ui", "main.mjs");
const outDir = path.join(PLUGIN_ROOT, "dist");
const outHtmlPath = path.join(outDir, "monitor.html");

const [jsRes, cssRes, tpl] = await Promise.all([
  esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: "esm",
    target: "es2022",
    minify: true,
    write: false,
  }),
  esbuild.transform(await fs.promises.readFile(cssPath, "utf8"), {
    loader: "css",
    minify: true,
  }),
  fs.promises.readFile(templatePath, "utf8"),
]);

const jsCode = jsRes.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const cssCode = cssRes.code.trim();

const finalHtml = tpl
  .replace("<!-- INLINE_STYLE -->", () => `<style>${cssCode}</style>`)
  .replace("<!-- INLINE_SCRIPT -->", () => `<script type="module">${jsCode}</script>`);

await fs.promises.mkdir(outDir, { recursive: true });
await fs.promises.writeFile(outHtmlPath, finalHtml, "utf8");
const stat = await fs.promises.stat(outHtmlPath);
console.log(`Built ${outHtmlPath} (${stat.size} bytes)`);
