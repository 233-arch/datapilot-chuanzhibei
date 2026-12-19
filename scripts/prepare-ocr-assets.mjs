import { copyFileSync, mkdirSync, renameSync, statSync, utimesSync } from "node:fs";
import { resolve } from "node:path";

// Ship workers and language models from the same origin. Use the lockfile to
// reproduce the assets and keep npm binaries out of the source archive.
const coreVariants = ["lstm", "simd-lstm", "relaxedsimd-lstm"];
const assets = [
  ["tesseract.js/dist/tesseract.min.js", "tesseract.min.js"],
  ["tesseract.js/dist/worker.min.js", "worker.min.js"],
  ["tesseract.js/LICENSE.md", "TESSERACT-JS-LICENSE.txt"],
  ["tesseract.js-core/LICENSE", "TESSERACT-CORE-LICENSE.txt"],
  ...coreVariants.map(variant => [`tesseract.js-core/tesseract-core-${variant}.wasm.js`, `tesseract-core-${variant}.wasm.js`]),
  ...["chi_sim", "eng"].map(language => [`@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`, `${language}.traineddata.gz`]),
];

export function prepareOcrAssets(root = process.cwd()) {
  const output = resolve(root, "public", "ocr-runtime");
  mkdirSync(output, { recursive: true });
  for (const [relative, name] of assets) {
    const source = resolve(root, "node_modules", relative);
    const target = resolve(output, name);
    const from = statSync(source);
    const previous = statSync(target, { throwIfNoEntry: false });
    if (previous?.size === from.size && Math.abs(previous.mtimeMs - from.mtimeMs) < 2) continue;
    const temporary = `${target}.${process.pid}.tmp`;
    copyFileSync(source, temporary);
    utimesSync(temporary, from.atime, from.mtime);
    renameSync(temporary, target);
  }
}
