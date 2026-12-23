// Local message filters: matching messages collapse to a thin strip that opens on click.
// They are not removed from the page, because Telegram measures them while scrolling,
// and nothing about them leaves the browser.
import { createElement } from "../dom.js";
import { downloadsModule } from "../download/index.js";
import { isFilteredMessage, parseFilterRules } from "../pure.js";
import { queryFirst } from "../selectors.js";
import { state } from "../state.js";

const STYLE_ID = "tel-message-filter";
const ATTRIBUTE = "data-tel-filtered";
const MESSAGES = ".bubble[data-mid],.Message[data-message-id]";

export const messageFilters = (() => {
  let source = "";
  /** @type {ReturnType<typeof parseFilterRules>["rules"]} */
  let rules = [];
  /** @type {WeakMap<Element, string>} what was judged last for this node */
  let judged = new WeakMap();
  /** @type {Set<string>} messages the user opened */
  const revealed = new Set();

  /** @param {Element} node */
  const keyOf = (node) =>
    `${node.getAttribute("data-peer-id") || ""}:${node.getAttribute("data-mid") || node.getAttribute("data-message-id") || ""}`;

  /** The text without the time that Telegram keeps inside it. @param {Element} body */
  const messageText = (body) => {
    const copy = /** @type {Element} */ (body.cloneNode(true));
    for (const meta of copy.querySelectorAll(".time,.MessageMeta")) meta.remove();
    return (copy.textContent || "").trim().slice(0, 4000);
  };

  const clear = () => {
    for (const node of document.querySelectorAll(`[${ATTRIBUTE}]`)) node.removeAttribute(ATTRIBUTE);
    document.getElementById(STYLE_ID)?.remove();
    judged = new WeakMap();
  };

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    document.head.append(
      createElement("style", {
        attributes: { id: STYLE_ID },
        text: `[${ATTRIBUTE}]{max-height:26px!important;min-height:0!important;overflow:hidden!important;opacity:.35;cursor:pointer}
          [${ATTRIBUTE}]>*{filter:blur(7px);pointer-events:none}`,
      }),
    );
  };

  document.addEventListener(
    "click",
    (event) => {
      const node = event.target instanceof Element ? event.target.closest(`[${ATTRIBUTE}]`) : null;
      if (!node) return;
      event.preventDefault();
      event.stopPropagation();
      revealed.add(keyOf(node));
      node.removeAttribute(ATTRIBUTE);
    },
    true,
  );

  const refresh = () => {
    const text = state.settings.messageFilters;
    if (text !== source) {
      clear();
      source = text;
      rules = parseFilterRules(text).rules;
    }
    const root = rules.length ? queryFirst("chatRoot") : null;
    if (!root) return;
    ensureStyle();
    const chat = downloadsModule.currentChatTitle();
    for (const node of root.querySelectorAll(MESSAGES)) {
      const body = node.querySelector(".message,.text-content");
      const signature = `${chat}\n${body?.textContent || ""}`;
      if (judged.get(node) === signature) continue;
      judged.set(node, signature);
      const message = body ? messageText(body) : "";
      const hide =
        Boolean(message) && !revealed.has(keyOf(node)) && isFilteredMessage(rules, chat, message);
      node.toggleAttribute(ATTRIBUTE, hide);
    }
  };

  return { refresh };
})();
