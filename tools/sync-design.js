const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const src = path.join(root, "design");
const partsDir = path.join(src, "parts");
const targets = [path.join(root, "docs", "design"), path.join(root, "public", "design")];

// Assemble design/parts/*.css -> design/athena-demo.css deterministically when partials exist
if (fs.existsSync(partsDir) && fs.statSync(partsDir).isDirectory()) {
  const partFiles = fs.readdirSync(partsDir).filter((f) => f.endsWith(".css")).sort();
  if (partFiles.length > 0) {
    const assembled = partFiles.map((f) => fs.readFileSync(path.join(partsDir, f), "utf8")).join("\n");
    const outCss = path.join(src, "athena-demo.css");
    const prevCss = fs.existsSync(outCss) ? fs.readFileSync(outCss, "utf8") : "";
    if (assembled !== prevCss) {
      fs.writeFileSync(outCss, assembled, "utf8");
      console.log("assembled design/athena-demo.css from " + partFiles.length + " partials");
    }
  }
}

const files = fs.readdirSync(src).filter((f) => fs.statSync(path.join(src, f)).isFile());
let copied = 0;
let drift = 0;

for (const t of targets) {
  fs.mkdirSync(t, { recursive: true });
  for (const f of files) {
    const a = fs.readFileSync(path.join(src, f));
    const b = path.join(t, f);
    const exists = fs.existsSync(b);
    const same = exists && fs.readFileSync(b).equals(a);
    if (!same) {
      fs.writeFileSync(b, a);
      copied++;
      console.log("synced " + path.relative(root, b));
    }
    // report extra files in mirror that are not in source
  }
  for (const f of fs.readdirSync(t)) {
    if (!files.includes(f)) {
      console.log("EXTRA in mirror (not in design/): " + path.relative(root, path.join(t, f)));
      drift++;
    }
  }
}

console.log("sync-design: " + files.length + " files × " + targets.length + " mirrors, " + copied + " updated, " + drift + " extras");
if (drift) process.exitCode = 1;
