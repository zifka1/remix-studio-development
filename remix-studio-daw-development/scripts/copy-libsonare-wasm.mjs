import { copyFile, mkdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(
  root,
  "../node_modules/@libraz/libsonare/dist/sonare-analysis.wasm",
);
const publicDir = path.resolve(root, "../public");
const destination = path.join(publicDir, "sonare-analysis.wasm");

await mkdir(publicDir, { recursive: true });

try {
  const sourceInfo = await stat(source);
  if (!sourceInfo.isFile() || sourceInfo.size < 100_000) {
    throw new Error("The libsonare analysis WASM file is missing or unexpectedly small.");
  }

  await copyFile(source, destination);

  const copiedInfo = await stat(destination);
  if (copiedInfo.size !== sourceInfo.size) {
    throw new Error("The copied libsonare WASM asset does not match the package asset.");
  }

  process.stdout.write(
    `Prepared libsonare analysis WASM (${copiedInfo.size.toLocaleString()} bytes).\\n`,
  );
} catch (error) {
  process.stderr.write(
    "Could not prepare libsonare analysis WASM. Ensure @libraz/libsonare is installed.\\n",
  );
  throw error;
}
