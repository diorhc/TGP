// Web K keeps each message (and its document) in page JavaScript objects that a
// sandboxed userscript cannot read. A tiny page-world listener answers "which file
// belongs to message N" with the same /k/stream/ URL the viewer itself would use,
// so videos, voice notes and round videos download without opening the viewer or
// pressing play. Photos are not served by /k/stream/: for them the page asks its own
// download manager for the largest size and answers with that same-origin blob URL,
// tagged "#photo=<id>" so the file keeps a stable identity. Every answer is
// re-validated here; the page is never trusted to pick an origin, a path outside
// /k/stream/ (or a same-origin photo blob) or a media type.
// The same listener lists older messages page by page through Telegram's own message
// manager, so a whole chat is scanned without scrolling. It only reads: nothing is sent
// to the chat and nothing is marked as read.
import { randomId } from "./dom.js";
import { getExtensionFromMime, normalizeMediaUrl } from "./pure.js";

const REQUEST = "tel-plus:resolve";
const RESPONSE = "tel-plus:resolved";
const READY_ATTRIBUTE = "data-tel-plus-bridge";

/**
 * Runs in the page. Serialized with Function.prototype.toString, so it must stay
 * self-contained.
 * @param {string} request
 * @param {string} response
 * @param {string} ready
 */
function pageMain(request, response, ready) {
  const root = document.documentElement;
  if (root.hasAttribute(ready)) return;
  root.setAttribute(ready, "1");
  document.addEventListener(request, async (event) => {
    /** @type {{ id?: string, action?: string, peer?: string, theme?: string, offset?: number, limit?: number, any?: boolean, preview?: boolean, items?: Array<{ peer?: string, mid?: string }>, wait?: number }} */
    let req;
    try {
      req = JSON.parse(/** @type {CustomEvent} */ (event).detail);
    } catch {
      return;
    }
    const win = /** @type {any} */ (window);
    const chat = win.appImManager?.chat;
    const base = location.pathname.replace(/[^/]*$/, "");
    const managers = chat?.managers || win.appImManager?.managers;
    /** @param {any} detail */
    const reply = (detail) =>
      document.dispatchEvent(
        new CustomEvent(response, { detail: JSON.stringify({ id: req.id, ...detail }) }),
      );
    /** @param {any} photo */
    const largestSize = (photo) => {
      if (photo?._ !== "photo" || !Array.isArray(photo.sizes)) return null;
      if (!/^\d+$/.test(String(photo.id))) return null;
      return (
        photo.sizes
          .filter(
            (/** @type {any} */ size) =>
              (size._ === "photoSize" || size._ === "photoSizeProgressive") && size.w && size.h,
          )
          .sort((/** @type {any} */ a, /** @type {any} */ b) => b.w * b.h - a.w * a.h)[0] || null
      );
    };
    /** A size just big enough for a grid tile. @param {any} media photo or document */
    const previewSize = (media) => {
      const sizes = (media?.sizes || media?.thumbs || [])
        .filter((/** @type {any} */ size) => size._ === "photoSize" && size.w && size.h)
        .sort((/** @type {any} */ a, /** @type {any} */ b) => a.w * a.h - b.w * b.h);
      return (
        sizes.find((/** @type {any} */ size) => Math.max(size.w, size.h) >= 200) || sizes.at(-1)
      );
    };
    /** @param {any} size */
    const photoBytes = (size) =>
      size._ === "photoSizeProgressive" && Array.isArray(size.sizes)
        ? Math.max(0, ...size.sizes)
        : Number(size.size) || 0;
    /** @param {any} doc @param {any} message */
    const documentResult = (doc, message) => {
      if (
        doc?._ !== "document" ||
        !doc.id ||
        !doc.access_hash ||
        !Array.isArray(doc.file_reference) ||
        !Number.isSafeInteger(doc.size)
      )
        return null;
      const meta = {
        dcId: doc.dc_id,
        location: {
          _: "inputDocumentFileLocation",
          id: doc.id,
          access_hash: doc.access_hash,
          file_reference: doc.file_reference,
        },
        size: doc.size,
        mimeType: doc.mime_type,
      };
      return {
        url: `${location.origin}${base}stream/${encodeURIComponent(JSON.stringify(meta))}`,
        mime: String(doc.mime_type || ""),
        size: doc.size,
        type: String(doc.type || ""),
        name: String(doc.file_name || ""),
        date: Number(message.date) || 0,
        width: Number(doc.w) || 0,
        height: Number(doc.h) || 0,
      };
    };
    /** @param {string} peer @param {number} mid */
    const lookup = async (peer, mid) => {
      if (chat && String(chat.peerId) === peer && typeof chat.getMessage === "function") {
        const message = chat.getMessage(mid);
        if (message) return message;
      } else if (!req.any) return null;
      return (await managers?.appMessagesManager?.getMessageByPeer?.(Number(peer), mid)) || null;
    };
    /** @type {Map<string, Promise<string>>} */
    const names = new Map();
    /** @param {any} peer */
    const peerName = (peer) => {
      const key = String(peer ?? "");
      if (!key) return Promise.resolve("");
      if (!names.has(key))
        names.set(
          key,
          Promise.resolve()
            .then(() => managers.appPeersManager.getPeer(Number(peer)))
            .then((/** @type {any} */ data) =>
              String(
                data?.title || [data?.first_name, data?.last_name].filter(Boolean).join(" ") || "",
              ),
            )
            .catch(() => ""),
        );
      return /** @type {Promise<string>} */ (names.get(key));
    };
    if (req.action === "probe") {
      reply({
        probe: {
          chat: Boolean(chat),
          message: typeof chat?.getMessage === "function",
          history: typeof managers?.appMessagesManager?.getHistory === "function",
          photo: typeof win.appDownloadManager?.downloadMediaURL === "function",
        },
      });
      return;
    }
    if (req.action === "escape") {
      // Telegram hears Escape first and would close the chat under an open window of ours.
      const navigation = win.appNavigationController;
      const ready = typeof navigation?.registerEscapeHandler === "function";
      if (ready)
        navigation.registerEscapeHandler(
          () =>
            !document
              .getElementById("tel-plus-root")
              ?.shadowRoot?.querySelector(
                "#tel-settings-overlay,#tel-edge-quick-drawer[data-open=true],.tel-notch-confirm",
              ),
        );
      reply({ ready });
      return;
    }
    if (req.action === "theme") {
      const control = win.themeController;
      const wanted = String(req.theme);
      let switched = false;
      try {
        // Telegram also has a second dark theme: keep it when the page is dark already.
        if (wanted === "system" || control.isNight() !== (wanted === "night"))
          await control.switchTheme(wanted);
        switched = true;
      } catch {}
      reply({ switched });
      return;
    }
    if (req.action === "history") {
      try {
        const peer = String(req.peer);
        const history = await managers.appMessagesManager.getHistory({
          peerId: Number(peer),
          threadId: String(chat?.peerId) === peer ? chat.threadId || undefined : undefined,
          monoforumThreadId:
            String(chat?.peerId) === peer ? chat.monoforumThreadId || undefined : undefined,
          offsetId: Number(req.offset) || 0,
          addOffset: 0,
          limit: Number(req.limit) || 100,
        });
        const mids = Array.from(history?.history || [], Number).filter(
          (mid) => mid > 0 && (!req.offset || mid < Number(req.offset)),
        );
        const messages = await Promise.all(
          mids.map(async (mid) => {
            const message = await lookup(peer, mid).catch(() => null);
            const base = {
              mid: String(mid),
              id: Number(message?.id) || 0,
              date: Number(message?.date) || 0,
            };
            if (message?._ !== "message") return base;
            const media = message.media;
            // A view-once file must not outlive the chat it was sent to.
            if (!media || media.ttl_seconds) return base;
            const thumb = media.document ? null : largestSize(media.photo);
            const file = media.document
              ? documentResult(media.document, message)
              : thumb && {
                  url: `blob:${location.origin}/pending#photo=${media.photo.id}`,
                  mime: "image/jpeg",
                  size: photoBytes(thumb),
                  type: "photo",
                  name: "",
                  date: Number(message.date) || 0,
                };
            if (!file) return base;
            return {
              ...base,
              file,
              caption: String(message.message || "").slice(0, 4096),
              author: String(message.post_author || "") || (await peerName(message.fromId ?? peer)),
            };
          }),
        );
        reply({
          history: {
            messages,
            next: mids.length ? Math.min(...mids) : 0,
            total: Number(history?.count) || 0,
          },
        });
      } catch {
        reply({ history: null });
      }
      return;
    }
    /** @param {any} photo @param {any} message @param {any} thumb */
    const photoResult = async (photo, message, thumb) => {
      const manager = win.appDownloadManager;
      if (typeof manager?.downloadMediaURL !== "function") return null;
      if (!thumb || !/^\d+$/.test(String(photo.id))) return null;
      let timer = 0;
      // An export passes thousands of photos: take the bytes themselves and let Telegram
      // forget them, or its URL cache would keep every one in memory.
      const work =
        req.any && typeof manager.downloadMedia === "function"
          ? Promise.resolve(manager.downloadMedia({ media: photo, thumb })).then(
              (/** @type {any} */ blob) => {
                manager.forgetDownload?.({ media: photo, thumb });
                return blob?.size
                  ? URL.createObjectURL(new Blob([blob], { type: "image/jpeg" }))
                  : null;
              },
            )
          : manager.downloadMediaURL({ media: photo, thumb });
      const url = await Promise.race([
        work,
        new Promise((resolve) => {
          // One slow photo must not hold back the answer for the rest of the batch.
          timer = setTimeout(() => resolve(null), Number(req.wait) || 15000);
        }),
      ]).finally(() => clearTimeout(timer));
      if (typeof url !== "string" || !url.startsWith(`blob:${location.origin}/`)) return null;
      return {
        url: `${url}#photo=${photo.id}`,
        mime: "image/jpeg",
        size: photoBytes(thumb) || (req.preview ? 1 : 0),
        type: "photo",
        name: "",
        date: Number(message.date) || 0,
        width: Number(thumb.w) || 0,
        height: Number(thumb.h) || 0,
      };
    };
    /** @param {{ peer?: string, mid?: string }} item */
    const answer = async (item) => {
      if (!item.peer || !item.mid) return null;
      const message = await lookup(String(item.peer), Number(item.mid));
      const media = message?.media;
      if (!media || media.ttl_seconds) return null;
      if (req.preview) {
        const source = media.document || media.photo;
        return source ? await photoResult(source, message, previewSize(source)) : null;
      }
      if (media.document) return documentResult(media.document, message);
      return media.photo ? await photoResult(media.photo, message, largestSize(media.photo)) : null;
    };
    const items = Array.isArray(req.items) ? req.items : [];
    const out = await Promise.all(items.map((item) => answer(item).catch(() => null)));
    reply({ items: out });
  });
}

/**
 * @typedef {{
 *   url: string,
 *   handler: TelMediaHandler,
 *   name: string,
 *   type: string,
 *   mime: string,
 *   size: number,
 *   date: number,
 *   width?: number,
 *   height?: number,
 * }} TelResolvedMedia
 *
 * @typedef {{
 *   mid: string,
 *   id: number,
 *   date: number,
 *   author: string,
 *   caption: string,
 *   media: TelResolvedMedia | null,
 * }} TelHistoryMessage
 *
 * @typedef {{ messages: TelHistoryMessage[], next: number, total: number }} TelHistoryPage
 */

/**
 * @param {unknown} value
 * @param {string} base
 * @returns {TelResolvedMedia | null}
 */
export const validateResolved = (value, base) => {
  if (!value || typeof value !== "object") return null;
  const item = /** @type {Record<string, unknown>} */ (value);
  const url = normalizeMediaUrl(String(item.url || ""), base);
  if (!url) return null;
  const parsed = new URL(url);
  const origin = new URL(base).origin;
  const mime = String(item.mime || "").toLowerCase();
  const type = String(item.type || "");
  if (parsed.protocol === "blob:") {
    // Only a photo from the page's own download manager comes back as a blob.
    if (
      type !== "photo" ||
      mime !== "image/jpeg" ||
      !url.startsWith(`blob:${origin}/`) ||
      !/^blob:[^#]+\/[\w-]+#photo=\d+$/.test(url)
    )
      return null;
  } else if (parsed.origin !== origin || !/^\/k\/stream\/[^/]+$/.test(parsed.pathname)) return null;
  /** @type {TelMediaHandler | null} */
  let handler = null;
  if (type === "voice" || type === "audio" || /^audio\//.test(mime)) handler = "downloadAudio";
  else if (["video", "round", "gif"].includes(type) || /^video\//.test(mime))
    handler = "downloadVideo";
  else if (/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(mime)) handler = "downloadImage";
  // Archives, PDFs, animated stickers: Telegram serves them as an opaque stream.
  else handler = "downloadDocument";
  const size = Number(item.size);
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  return {
    url,
    handler,
    name: typeof item.name === "string" ? item.name.slice(0, 200) : "",
    type,
    mime,
    size,
    date: Number.isSafeInteger(Number(item.date)) ? Number(item.date) : 0,
    width: Number(item.width) || 0,
    height: Number(item.height) || 0,
  };
};

/**
 * A readable name for files Telegram ships without one (voice notes, round
 * videos, camera clips): kind plus the message time.
 * @param {TelResolvedMedia} media
 */
export const suggestedName = (media) => {
  if (media.name) return media.name;
  const kind = media.type === "voice" ? "voice" : media.type === "round" ? "round" : "";
  if (!kind && !media.date) return "";
  const when = media.date ? new Date(media.date * 1000) : new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const stamp = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}_${pad(when.getHours())}-${pad(when.getMinutes())}-${pad(when.getSeconds())}`;
  const fallback =
    media.handler === "downloadAudio"
      ? "ogg"
      : media.handler === "downloadImage"
        ? "jpg"
        : media.handler === "downloadDocument"
          ? "bin"
          : "mp4";
  const label =
    kind ||
    (media.handler === "downloadAudio"
      ? "audio"
      : media.handler === "downloadImage"
        ? "photo"
        : media.handler === "downloadDocument"
          ? "file"
          : "video");
  const extension =
    media.mime === "application/x-tgsticker" ? "tgs" : getExtensionFromMime(media.mime, fallback);
  return `${label}_${stamp}.${extension}`;
};

export const pageBridge = (() => {
  let injected = false;

  const available = () => document.documentElement.getAttribute(READY_ATTRIBUTE) === "1";

  const inject = () => {
    if (injected || available()) return available();
    injected = true;
    try {
      const script = document.createElement("script");
      script.textContent = `(${pageMain.toString()})(${JSON.stringify(REQUEST)},${JSON.stringify(RESPONSE)},${JSON.stringify(READY_ATTRIBUTE)});`;
      (document.head || document.documentElement).append(script);
      script.remove();
    } catch {}
    return available();
  };

  /** Web K only: Web A renders file URLs into the DOM and keeps no page globals. */
  const supported = () => /^\/k\//.test(location.pathname);

  /**
   * @param {Element} node
   * @returns {{ peer: string, mid: string } | null}
   */
  const messageRef = (node) => {
    const owner = node.closest("[data-mid][data-peer-id]");
    const mid = owner?.getAttribute("data-mid") || "";
    const peer = owner?.getAttribute("data-peer-id") || "";
    return /^\d+$/.test(mid) && /^-?\d+$/.test(peer) ? { peer, mid } : null;
  };

  /**
   * One question to the page; null when it cannot or does not answer in time.
   * @param {Record<string, unknown>} body
   * @param {number} timeout
   * @returns {Promise<any>}
   */
  const ask = (body, timeout) =>
    new Promise((done) => {
      if (!supported() || !inject()) {
        done(null);
        return;
      }
      const id = randomId("bridge");
      /** @param {any} data */
      const finish = (data) => {
        clearTimeout(timer);
        document.removeEventListener(RESPONSE, onReply);
        done(data);
      };
      /** @param {Event} event */
      const onReply = (event) => {
        let data;
        try {
          data = JSON.parse(String(/** @type {CustomEvent} */ (event).detail));
        } catch {
          return;
        }
        if (data?.id === id) finish(data);
      };
      const timer = setTimeout(() => finish(null), timeout);
      document.addEventListener(RESPONSE, onReply);
      document.dispatchEvent(new CustomEvent(REQUEST, { detail: JSON.stringify({ ...body, id }) }));
    });

  /**
   * @param {Array<{ peer: string, mid: string } | null>} refs
   * @param {{ timeout?: number, any?: boolean, preview?: boolean }} [options] `any`: also chats
   *   that are not open; `preview`: a small picture instead of the file itself
   * @returns {Promise<Array<TelResolvedMedia | null>>}
   */
  const resolveRefs = async (refs, options = {}) => {
    const timeout = options.timeout ?? Math.min(60000, 8000 + 500 * refs.length);
    const data = refs.length
      ? await ask(
          {
            items: refs.map((ref) => ref || {}),
            any: options.any || undefined,
            preview: options.preview || undefined,
            wait: Math.max(500, timeout - 1000),
          },
          timeout,
        )
      : null;
    return refs.map((ref, index) =>
      ref && Array.isArray(data?.items) ? validateResolved(data.items[index], location.href) : null,
    );
  };

  /** @param {Element[]} nodes @param {number} [timeout] */
  const resolve = (nodes, timeout) => resolveRefs(nodes.map(messageRef), { timeout });

  /**
   * One page of messages older than `offset` (0 starts at the newest).
   * @param {{ peer: string, offset?: number }} query
   * @returns {Promise<TelHistoryPage | null>} null when this client has no such API
   */
  const history = async ({ peer, offset = 0 }) => {
    const data = (
      await ask({ action: "history", peer, offset, limit: 100 }, offset ? 45000 : 15000)
    )?.history;
    if (!data || !Array.isArray(data.messages)) return null;
    return {
      messages: data.messages
        .filter((/** @type {any} */ item) => /^\d+$/.test(String(item?.mid)))
        .map((/** @type {any} */ item) => ({
          mid: String(item.mid),
          id: Number(item.id) || 0,
          date: Number(item.date) || 0,
          author: String(item.author || "").slice(0, 200),
          caption: String(item.caption || "").slice(0, 4096),
          media: item.file ? validateResolved(item.file, location.href) : null,
        })),
      next: Number.isSafeInteger(data.next) && data.next > 0 ? data.next : 0,
      total: Number(data.total) || 0,
    };
  };

  /** Switches Telegram itself, as its own settings do. @param {TelUiTheme} theme */
  const setTheme = async (theme) =>
    Boolean(
      (
        await ask(
          {
            action: "theme",
            theme: { auto: "system", dark: "night", light: "day" }[theme],
          },
          5000,
        )
      )?.switched,
    );

  /** Keeps Escape for the script's own windows while one of them is open. */
  const holdEscape = async () => {
    for (let attempt = 0; attempt < 10 && supported(); attempt++) {
      if ((await ask({ action: "escape" }, 1500))?.ready) return;
      await new Promise((done) => setTimeout(done, 1000));
    }
  };

  /** Which page APIs still answer; used by the diagnostics. */
  const probe = async () => (await ask({ action: "probe" }, 1500))?.probe || null;

  return { resolve, resolveRefs, history, setTheme, holdEscape, probe, supported, messageRef };
})();
