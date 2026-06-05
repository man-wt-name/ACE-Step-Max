import { Client } from "@gradio/client";
import { config } from '../config/index.js';

let clientInstance: Client | null = null;
let connectionPromise: Promise<Client> | null = null;
let lastHealthyAt = 0;

const HEALTH_CHECK_INTERVAL_MS = 30_000;
const RECONNECT_DELAY_MS = 2_000;
const MAX_RECONNECT_ATTEMPTS = 3;

/**
 * Get a Gradio client, reusing the cached connection when healthy.
 * If the cached client is stale or has errored, forces a reconnection.
 */
export async function getGradioClient(): Promise<Client> {
  if (clientInstance) {
    // If we haven't verified health recently, do a quick check
    if (Date.now() - lastHealthyAt > HEALTH_CHECK_INTERVAL_MS) {
      const alive = await isGradioAvailable();
      if (alive) {
        lastHealthyAt = Date.now();
        return clientInstance;
      }
      // Connection is dead — force reconnect
      console.warn('[Gradio] Cached client is stale, reconnecting...');
      resetGradioClient();
    } else {
      return clientInstance;
    }
  }

  if (connectionPromise) return connectionPromise;

  connectionPromise = (async () => {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= MAX_RECONNECT_ATTEMPTS; attempt++) {
      try {
        const client = await Client.connect(config.acestep.apiUrl, {
          events: ["data", "status"],
        });
        clientInstance = client;
        lastHealthyAt = Date.now();
        console.log(`[Gradio] Connected to ${config.acestep.apiUrl} (attempt ${attempt})`);
        return client;
      } catch (error) {
        lastError = error as Error;
        console.warn(`[Gradio] Connection attempt ${attempt}/${MAX_RECONNECT_ATTEMPTS} failed:`, (error as Error).message);
        if (attempt < MAX_RECONNECT_ATTEMPTS) {
          await new Promise(r => setTimeout(r, RECONNECT_DELAY_MS * attempt));
        }
      }
    }
    connectionPromise = null;
    throw lastError || new Error('Failed to connect to Gradio');
  })();

  try {
    return await connectionPromise;
  } finally {
    connectionPromise = null;
  }
}

/**
 * Reset the cached Gradio client, forcing a new connection on next use.
 * Call this when you detect the Gradio server has restarted.
 */
export function resetGradioClient(): void {
  clientInstance = null;
  connectionPromise = null;
  lastHealthyAt = 0;
}

/**
 * Mark the current client as unhealthy after a request failure.
 * Next call to getGradioClient() will verify health before reuse.
 */
export function markClientUnhealthy(): void {
  lastHealthyAt = 0;
}

/**
 * Check if the Gradio app is reachable via HTTP.
 * Tries multiple well-known endpoints to handle version differences.
 */
export async function isGradioAvailable(): Promise<boolean> {
  const baseUrl = config.acestep.apiUrl;
  const candidates = [
    `${baseUrl}/gradio_api/info`,
    `${baseUrl}/info`,
    `${baseUrl}/`,
  ];

  for (const url of candidates) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (response.ok || response.status < 500) return true;
    } catch {
      // Try next candidate
    }
  }
  return false;
}
