import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import { AssistantCitationCommentEditor } from "../../components/chat/AssistantCitationCommentEditor";
import { ComposerContextActionsContext } from "../../components/composerContextActions";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import { useVoiceTranscriptionDestination } from "../../speech/useEnvironmentSpeechInput";
import { chooseAudioDestination, HEX_AUTO_GRANT_ID } from "../../speech/voiceConsent";
import { act, render } from "../../../test/render";
import { createHexVoiceInputPlatform } from "./createHexVoiceInputPlatform";
import {
  __resetHexSpeechForTests,
  HEX_SPEECH_LABEL,
  HEX_SPEECH_STATUS_URL,
  HEX_SPEECH_TRANSCRIBE_URL,
  useHexSpeechStatus,
} from "./hexSpeech";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);
const ENV_ID = EnvironmentId.make("env-local");

function resetEnv(): Disposable {
  localStorage.clear();
  __resetHexSpeechForTests();
  return {
    [Symbol.dispose]: () => {
      localStorage.clear();
      __resetHexSpeechForTests();
      vi.restoreAllMocks();
    },
  };
}

function HexStatusProbe() {
  const status = useHexSpeechStatus();
  return (
    <div
      data-hex-available={String(status.available)}
      data-hex-model={status.model ?? ""}
      data-hex-language={status.language ?? ""}
    />
  );
}

function DestinationProbe() {
  const destination = useVoiceTranscriptionDestination();
  return (
    <div
      data-hex={String(destination.hex === true)}
      data-on-device={String(destination.onDevice === true)}
      data-grant-id={destination.grantId ?? ""}
      data-label={destination.label ?? ""}
      data-offer-setup={String(destination.offerFirstRunSetup === true)}
    />
  );
}

describe("Hex local speech client", () => {
  it("probes /_t3-custom/speech/hex/status and re-probes on window focus", async () => {
    using _env = resetEnv();
    let available = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === HEX_SPEECH_STATUS_URL) {
        return new Response(
          JSON.stringify({ available, model: available ? "gigaam_v3" : null, language: "ru" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    await using screen = await render(<HexStatusProbe />);
    const el = screen.container.querySelector("[data-hex-available]")!;

    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
    expect(el.getAttribute("data-hex-available")).toBe("false");

    available = true;
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await vi.waitFor(() => {
      expect(el.getAttribute("data-hex-available")).toBe("true");
      expect(el.getAttribute("data-hex-model")).toBe("gigaam_v3");
      expect(el.getAttribute("data-hex-language")).toBe("ru");
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("auto-activates Hex when choice is null and respects explicit Off choice", async () => {
    using _env = resetEnv();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === HEX_SPEECH_STATUS_URL) {
        return new Response(
          JSON.stringify({ available: true, model: "gigaam_v3", language: "ru" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    await using screen = await render(<DestinationProbe />);
    const el = screen.container.querySelector("[data-hex]")!;

    await vi.waitFor(() => {
      expect(el.getAttribute("data-hex")).toBe("true");
      expect(el.getAttribute("data-on-device")).toBe("true");
      expect(el.getAttribute("data-grant-id")).toBe(HEX_AUTO_GRANT_ID);
      expect(el.getAttribute("data-label")).toBe(HEX_SPEECH_LABEL);
      expect(el.getAttribute("data-offer-setup")).toBe("false");
    });

    // Explicit Off must be respected even while Hex is available.
    await act(() => {
      chooseAudioDestination(null);
    });
    await vi.waitFor(() => {
      expect(el.getAttribute("data-hex")).toBe("false");
      expect(el.getAttribute("data-grant-id")).toBe("");
    });

    // Explicit Hex selection activates Hex with its own grant id.
    await act(() => {
      chooseAudioDestination({ kind: "hex" });
    });
    await vi.waitFor(() => {
      expect(el.getAttribute("data-hex")).toBe("true");
      expect(el.getAttribute("data-on-device")).toBe("true");
      expect(el.getAttribute("data-grant-id")).not.toBe("");
      expect(el.getAttribute("data-grant-id")).not.toBe(HEX_AUTO_GRANT_ID);
    });
  });

  it("transcribes Float32 PCM via POST /_t3-custom/speech/hex/transcribe and maps 503/timeout/abort errors", async () => {
    using _env = resetEnv();
    const pcmBytes = new Uint8Array(new Float32Array([0.25, -0.25]).buffer);
    const blobUrl = URL.createObjectURL(new Blob([pcmBytes], { type: "application/octet-stream" }));
    try {
      let mode: "ok" | "503" | "timeout" = "ok";
      const postCalls: Array<string> = [];
      const originalFetch = globalThis.fetch.bind(globalThis);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith("blob:")) {
          return originalFetch(input, init);
        }
        if (url.startsWith(HEX_SPEECH_TRANSCRIBE_URL)) {
          postCalls.push(url);
          if (mode === "503") {
            return new Response(JSON.stringify({ error: "Hex is not running" }), {
              status: 503,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (mode === "timeout") {
            throw new DOMException("Timed out", "TimeoutError");
          }
          return new Response(JSON.stringify({ text: "Голосовая заметка" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(null, { status: 404 });
      });

      const platform = createHexVoiceInputPlatform({
        hasAudioConsent: () => true,
        getTranscriptionOptions: () => ({
          speechLanguage: "ru",
          speechTranslateToEnglish: false,
          speechCustomWords: [],
          speechRemoveFillerWords: false,
          speechSilenceFiltering: false,
        }),
        getMicrophoneId: () => "default",
        onLevel: () => {},
        onDurationLimit: () => {},
        onError: () => {},
      });

      const prepared = await platform.transcriber.prepare({
        signal: new AbortController().signal,
      });

      // Success
      const text = await prepared.transcribe(blobUrl, { signal: new AbortController().signal });
      expect(text).toBe("Голосовая заметка");
      expect(postCalls[0]).toBe(`${HEX_SPEECH_TRANSCRIBE_URL}?language=ru`);

      // 503 -> VoiceTranscriptionError("unavailable")
      mode = "503";
      let caught: unknown;
      try {
        await prepared.transcribe(blobUrl, { signal: new AbortController().signal });
      } catch (error) {
        caught = error;
      }
      expect(isVoiceTranscriptionError(caught)).toBe(true);
      expect((caught as VoiceTranscriptionError).code).toBe("unavailable");

      // Timeout -> VoiceTranscriptionError("transcription-failed")
      mode = "timeout";
      caught = undefined;
      try {
        await prepared.transcribe(blobUrl, { signal: new AbortController().signal });
      } catch (error) {
        caught = error;
      }
      expect(isVoiceTranscriptionError(caught)).toBe(true);
      expect((caught as VoiceTranscriptionError).code).toBe("transcription-failed");

      // Aborted signal -> VoiceTranscriptionError("cancelled")
      mode = "ok";
      const abortController = new AbortController();
      abortController.abort();
      caught = undefined;
      try {
        await prepared.transcribe(blobUrl, { signal: abortController.signal });
      } catch (error) {
        caught = error;
      }
      expect(isVoiceTranscriptionError(caught)).toBe(true);
      expect((caught as VoiceTranscriptionError).code).toBe("cancelled");
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  });

  it("shows the microphone button in AssistantCitationCommentEditor when Hex is active", async () => {
    using _env = resetEnv();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === HEX_SPEECH_STATUS_URL) {
        return new Response(
          JSON.stringify({ available: true, model: "gigaam_v3", language: "ru" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 404 });
    });

    await using screen = await render(
      <SharedTooltipProvider>
        <ComposerContextActionsContext
          value={{
            environmentId: ENV_ID,
            expandImage: () => {},
            expandVideo: () => {},
            openFile: () => {},
            openMention: () => {},
            openPullRequest: () => {},
          }}
        >
          <AssistantCitationCommentEditor
            citation={{
              version: 1,
              environmentId: ENV_ID,
              threadId: ThreadId.make("thread-1"),
              messageId: MessageId.make("msg-1"),
              start: 0,
              end: 11,
              text: "Hello world",
              prefix: "",
              suffix: "",
            }}
            onSubmit={() => true}
            onCancel={() => {}}
          />
        </ComposerContextActionsContext>
      </SharedTooltipProvider>,
    );

    await vi.waitFor(() => {
      const micButton = screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Start voice input"]',
      );
      expect(micButton).not.toBeNull();
    });
  });
});
