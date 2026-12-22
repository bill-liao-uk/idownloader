import { OFFSCREEN_PATH } from "./constants.js";

let creating = null;

export async function ensureOffscreen() {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url]
  });
  if (contexts.length > 0) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ["BLOBS", "AUDIO_PLAYBACK"],
        justification: "Assemble downloaded segments into a Blob, save files, and play notification sounds."
      })
      .catch((error) => {
        if (!/already exists|single offscreen/i.test(String(error?.message || error))) throw error;
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function offscreenRequest(message) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await ensureOffscreen();
      const response = await chrome.runtime.sendMessage({ target: "offscreen", ...message });
      if (response) return response;
      lastError = new Error("The offscreen helper did not respond.");
    } catch (error) {
      lastError = error;
    }
    if (attempt === 0) await delay(120);
  }
  throw lastError || new Error("The offscreen helper is unavailable.");
}

export function revokeObjectUrl(url) {
  if (!url) return;
  offscreenRequest({ type: "REVOKE_URL", url }).catch(() => {});
}
