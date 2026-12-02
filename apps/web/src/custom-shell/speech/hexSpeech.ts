import { useSyncExternalStore } from "react";

export const HEX_SPEECH_LABEL = "Hex (GigaAM V3)";
export const HEX_SPEECH_STATUS_URL = "/_t3-custom/speech/hex/status";
export const HEX_SPEECH_TRANSCRIBE_URL = "/_t3-custom/speech/hex/transcribe";

export interface HexSpeechStatus {
  readonly available: boolean;
  readonly model: string | null;
  readonly language: string | null;
}

const UNAVAILABLE_STATUS: HexSpeechStatus = {
  available: false,
  model: null,
  language: null,
};

let status: HexSpeechStatus = UNAVAILABLE_STATUS;
let probe: Promise<void> | undefined;
let probedOnce = false;
const listeners = new Set<() => void>();

function sameStatus(a: HexSpeechStatus, b: HexSpeechStatus): boolean {
  return a.available === b.available && a.model === b.model && a.language === b.language;
}

function parseHexSpeechStatus(value: unknown): HexSpeechStatus {
  if (typeof value !== "object" || value === null) return UNAVAILABLE_STATUS;
  const record = value as Record<string, unknown>;
  const available = record.available === true;
  const model = typeof record.model === "string" && record.model.length > 0 ? record.model : null;
  const language =
    typeof record.language === "string" && record.language.length > 0 ? record.language : null;
  return { available, model, language };
}

function setStatus(next: HexSpeechStatus): void {
  if (sameStatus(status, next)) return;
  status = next;
  listeners.forEach((notify) => notify());
}

function probeStatus(force = false): void {
  if (probe) return;
  if (!force && probedOnce) return;
  if (typeof fetch !== "function") return;
  probedOnce = true;
  probe = fetch(HEX_SPEECH_STATUS_URL, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
  })
    .then(async (response) => {
      if (!response.ok) {
        setStatus(UNAVAILABLE_STATUS);
        return;
      }
      const data: unknown = await response.json();
      setStatus(parseHexSpeechStatus(data));
    })
    .catch(() => {
      setStatus(UNAVAILABLE_STATUS);
    })
    .finally(() => {
      probe = undefined;
    });
}

function onWindowFocus(): void {
  probeStatus(true);
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("focus", onWindowFocus);
  }
  listeners.add(listener);
  probeStatus(false);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("focus", onWindowFocus);
    }
  };
}

function readHexSpeechStatus(): HexSpeechStatus {
  return status;
}

export function useHexSpeechStatus(): HexSpeechStatus {
  return useSyncExternalStore(subscribe, readHexSpeechStatus, () => UNAVAILABLE_STATUS);
}

export function __resetHexSpeechForTests(): void {
  status = UNAVAILABLE_STATUS;
  probe = undefined;
  probedOnce = false;
}
