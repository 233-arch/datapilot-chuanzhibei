import type { Dataset } from "./data-engine";

export async function sha256(content: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", content);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function datasetDigest(dataset: Dataset) {
  return sha256(new TextEncoder().encode(JSON.stringify(dataset)));
}
