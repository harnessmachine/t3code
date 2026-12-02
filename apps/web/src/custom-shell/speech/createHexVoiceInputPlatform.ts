import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
  type VoiceInputErrorCode,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechTranscriptionOptions } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import { createBrowserPcmCapture } from "../../speech/browserPcmCapture";
import { HEX_SPEECH_TRANSCRIBE_URL } from "./hexSpeech";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

async function readErrorMessage(response: Response): Promise<string | null> {
  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const parsed = (await response.json()) as Record<string, unknown>;
      if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
        return parsed.error.trim();
      }
    }
  } catch {
    // Ignore malformed error body and fall back to default message.
  }
  return null;
}

function isTimeoutError(cause: unknown): boolean {
  return cause instanceof DOMException
    ? cause.name === "TimeoutError"
    : cause instanceof Error && cause.name === "TimeoutError";
}

/** Records 16 kHz mono Float32 PCM in the browser and transcribes locally via Hex on this Mac. */
export function createHexVoiceInputPlatform(input: {
  readonly hasAudioConsent: () => boolean;
  readonly getTranscriptionOptions: () => SpeechTranscriptionOptions;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onDurationLimit: () => void;
  readonly onError: (message: string, code?: VoiceInputErrorCode) => void;
}) {
  return createBrowserPcmCapture(input, async ({ signal }) => {
    const { speechLanguage } = input.getTranscriptionOptions();
    throwIfVoiceTranscriptionAborted(signal);
    const normalizedLanguage =
      speechLanguage && speechLanguage !== "auto" ? speechLanguage : undefined;
    const locale = normalizedLanguage ?? "auto";

    return {
      locale,
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        try {
          const recordingResponse = await fetch(uri, { signal: transcriptionSignal });
          const pcm = new Uint8Array(await recordingResponse.arrayBuffer());
          throwIfVoiceTranscriptionAborted(transcriptionSignal);
          if (!input.hasAudioConsent()) {
            throw new VoiceTranscriptionError({
              code: "cancelled",
              message: m(msg("Voice transcription was cancelled.")),
            });
          }

          const url = normalizedLanguage
            ? `${HEX_SPEECH_TRANSCRIBE_URL}?language=${encodeURIComponent(normalizedLanguage)}`
            : HEX_SPEECH_TRANSCRIBE_URL;

          const response = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
            },
            body: pcm,
            credentials: "same-origin",
            signal: transcriptionSignal,
          });
          throwIfVoiceTranscriptionAborted(transcriptionSignal);

          if (!response.ok) {
            const detail = await readErrorMessage(response);
            if (response.status === 503) {
              throw new VoiceTranscriptionError({
                code: "unavailable",
                message:
                  detail ?? m(msg("Hex is not running on this Mac. Open Hex and try again.")),
              });
            }
            if (response.status === 413) {
              throw new VoiceTranscriptionError({
                code: "transcription-failed",
                message: detail ?? m(msg("Recording is too long for Hex transcription.")),
              });
            }
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              message: detail ?? m(msg("Hex transcription failed. Check that Hex is running.")),
            });
          }

          const payload = (await response.json()) as Record<string, unknown>;
          throwIfVoiceTranscriptionAborted(transcriptionSignal);
          if (typeof payload.text !== "string") {
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              message: m(msg("Hex returned an invalid transcription response.")),
            });
          }
          return payload.text;
        } catch (cause) {
          throwIfVoiceTranscriptionAborted(transcriptionSignal);
          if (isVoiceTranscriptionError(cause)) throw cause;
          if (isTimeoutError(cause)) {
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              message: m(msg("Hex transcription timed out. Try a shorter recording.")),
              cause,
            });
          }
          throw new VoiceTranscriptionError({
            code: "transcription-failed",
            message: m(msg("Hex transcription failed. Check that Hex is running.")),
            cause,
          });
        }
      },
    };
  });
}
