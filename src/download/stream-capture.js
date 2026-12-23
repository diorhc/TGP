import { getExtensionFromMime } from "../pure.js";
import { logger, state } from "../state.js";
import { downloadCompatibility } from "./compat.js";

/** @param {HTMLVideoElement} videoElement */
const getCaptureStreamFunction = (videoElement) => {
  if (typeof videoElement.captureStream === "function") {
    const capture = videoElement.captureStream.bind(videoElement);
    return () => capture();
  }
  if (typeof videoElement.mozCaptureStream === "function") {
    const mozCapture = videoElement.mozCaptureStream.bind(videoElement);
    return () => mozCapture();
  }
  return null;
};

const pickRecorderMimeType = () => {
  if (typeof MediaRecorder === "undefined") return "";
  if (typeof MediaRecorder.isTypeSupported !== "function") return "";

  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
    "video/mp4",
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) || "";
};

/**
 * @param {HTMLVideoElement | null | undefined} videoElement
 * @param {{ maxDurationMs?: number, isCurrent?: () => boolean }} [options]
 * @returns {Promise<boolean>}
 */
export const captureStreamedVideo = async (videoElement, options = {}) => {
  if (!(videoElement instanceof HTMLVideoElement)) return false;
  if (typeof MediaRecorder === "undefined") return false;

  const getStream = getCaptureStreamFunction(videoElement);
  if (!getStream) return false;

  /** @type {MediaStream | null} */
  let stream = null;
  try {
    stream = getStream();
  } catch {
    return false;
  }
  if (!stream) return false;

  const activeStream = stream;
  const stopTracks = () => {
    try {
      for (const track of activeStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
    } catch {}
  };

  /** @type {MediaRecorder} */
  let recorder;
  try {
    const mimeType = pickRecorderMimeType();
    recorder = mimeType
      ? new MediaRecorder(activeStream, { mimeType })
      : new MediaRecorder(activeStream);
  } catch {
    stopTracks();
    return false;
  }

  const maxDurationMs = Math.min(Math.max(Number(options.maxDurationMs) || 12000, 3000), 30000);
  /** @type {Blob[]} */
  const chunks = [];
  const initialSource = videoElement.currentSrc || videoElement.src;
  const initialObject = videoElement.srcObject;
  const stillCurrent = () =>
    videoElement.isConnected &&
    (videoElement.currentSrc || videoElement.src) === initialSource &&
    videoElement.srcObject === initialObject &&
    (options.isCurrent?.() ?? true);

  return new Promise((resolve) => {
    let settled = false;
    /** @param {boolean} save */
    const finish = async (save) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      clearTimeout(watchdog);
      videoElement.removeEventListener("emptied", discard);
      window.removeEventListener("pagehide", discard);
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {}
      stopTracks();
      if (!save || !chunks.length || !stillCurrent()) {
        resolve(false);
        return;
      }
      try {
        const outputType = recorder.mimeType || "video/webm";
        const blob = new Blob(chunks, { type: outputType });
        const fileName = `telegram-stream-${Date.now()}.${getExtensionFromMime(outputType, "webm")}`;
        const strategy = await downloadCompatibility.saveBlob(
          blob,
          fileName,
          downloadCompatibility.resolveStrategy() === "picker"
            ? "browser"
            : state.settings.downloadLocation,
        );
        resolve(strategy !== "failed");
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Failed to save stream capture: ${msg}`);
        resolve(false);
      }
    };
    const discard = () => void finish(false);
    recorder.ondataavailable = (event) => {
      if (event.data?.size > 0) chunks.push(event.data);
    };
    recorder.onerror = discard;
    recorder.onstop = () => void finish(true);
    videoElement.addEventListener("emptied", discard);
    window.addEventListener("pagehide", discard);
    // Some implementations become inactive without emitting a final stop event.
    const watchdog = setTimeout(discard, maxDurationMs + 2000);
    const timeoutId = setTimeout(() => {
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          discard();
        }
      }
    }, maxDurationMs);
    try {
      recorder.start();
    } catch {
      discard();
    }
  });
};
