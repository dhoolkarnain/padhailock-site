// Copies only the public website into dist/, so server code and packages are never served as pages.
const fs = require("fs");
fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist");
for (const f of fs.readdirSync(".")) {
  if (f === "assets" || /\.(html|mp4|webmanifest|txt|xml|png|jpg|ico|svg)$/.test(f)) fs.cpSync(f, `dist/${f}`, { recursive: true });
}
