// Music Jam's part of the server is not open source. This stands in for it, so that the rest of the server runs.
import { NOINDEX } from "./shared.js";

export const PARTY_SWEEP = [];

export async function party() {
  return new Response("Not found", { status: 404, headers: NOINDEX });
}
