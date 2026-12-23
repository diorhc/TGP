import { createElement } from "../dom.js";

export const settingsBuilder = {
  /**
   * @param {string} id
   * @param {string} title
   * @param {string} description
   * @param {boolean} checked
   */
  createToggleCard(id, title, description, checked) {
    const row = createElement("div", {
      className: "tel-settings-row tel-settings-row--toggle",
      attributes: { tabindex: "0" },
    });
    const textWrap = createElement("div");
    textWrap.append(
      createElement("p", {
        className: "tel-settings-row-title",
        text: title,
      }),
      createElement("p", {
        className: "tel-settings-row-desc",
        text: description,
      }),
    );
    const controls = createElement("div", {
      className: "tel-settings-row-controls",
    });
    const check = createElement("span", {
      className: "tel-settings-check",
      attributes: { "aria-hidden": "true" },
    });
    const input = createElement("input", {
      type: "checkbox",
      checked,
      className: "tel-settings-hidden-input",
      attributes: { id, "aria-label": title, tabindex: "-1", "aria-hidden": "true" },
    });

    const toggle = () => {
      input.checked = !input.checked;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };

    row.setAttribute("role", "switch");
    row.setAttribute("aria-checked", input.checked ? "true" : "false");
    input.addEventListener("change", () => {
      check.classList.toggle("is-on", input.checked);
      row.setAttribute("aria-checked", input.checked ? "true" : "false");
    });
    check.classList.toggle("is-on", input.checked);

    row.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("button, a, select, input")) {
        return;
      }
      toggle();
    });

    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggle();
      }
    });
    controls.append(check, input);
    row.append(textWrap, controls);
    return { row, input };
  },

  /**
   * @param {string} id
   * @param {string} title
   * @param {string} description
   * @param {string} value
   * @param {Array<{ value: string, label: string }>} options
   */
  createSelectCard(id, title, description, value, options) {
    const row = createElement("div", { className: "tel-settings-row tel-settings-row--stacked" });
    const textWrap = createElement("div", { className: "tel-settings-select-meta" });
    textWrap.append(
      createElement("p", {
        className: "tel-settings-row-title",
        text: title,
      }),
      createElement("p", {
        className: "tel-settings-row-desc",
        text: description,
      }),
    );
    const selectWrap = createElement("div", {
      className: "tel-settings-select-wrap",
    });
    const select = createElement("select", {
      className: "tel-settings-select",
      attributes: { id, "aria-label": title },
    });
    options.forEach((option) => {
      const optionNode = createElement("option", {
        text: option.label,
        value: option.value,
      });
      if (option.value === value) optionNode.selected = true;
      select.appendChild(optionNode);
    });
    selectWrap.appendChild(select);
    textWrap.appendChild(selectWrap);
    row.append(textWrap);
    return { row, select };
  },

  /**
   * @param {string} id
   * @param {string} title
   * @param {string} description
   * @param {string} value
   * @param {string} [placeholder]
   */
  createTextCard(id, title, description, value, placeholder = "") {
    const row = createElement("div", { className: "tel-settings-row tel-settings-row--stacked" });
    const textWrap = createElement("div", { className: "tel-settings-select-meta" });
    textWrap.append(
      createElement("p", {
        className: "tel-settings-row-title",
        text: title,
      }),
      createElement("p", {
        className: "tel-settings-row-desc",
        text: description,
      }),
    );
    const input = createElement("input", {
      type: "text",
      className: "tel-settings-input",
      attributes: {
        id,
        "aria-label": title,
        placeholder,
        spellcheck: "false",
        autocomplete: "off",
        maxlength: "200",
      },
    });
    input.value = value;
    textWrap.appendChild(input);
    row.append(textWrap);
    return { row, input };
  },

  /**
   * @param {Array<Record<string, string>>} paths
   * @param {string} [viewBox]
   */
  createIcon(paths, viewBox = "0 0 24 24") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");

    paths.forEach((pathDefinition) => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      Object.entries(pathDefinition).forEach(([key, value]) => {
        path.setAttribute(key, value);
      });
      svg.appendChild(path);
    });

    return svg;
  },
};
