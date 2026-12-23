import { extrasModule } from "./extras.js";
import { uiLauncher } from "./launcher.js";
import { uiMediaButtons } from "./media-buttons.js";
import { messageFilters } from "./message-filters.js";
import { selectionModule } from "./selection.js";

export const uiModule = {
  bind: () => uiMediaButtons.bind(),
  refresh() {
    uiMediaButtons.refresh();
    uiLauncher.refresh();
    selectionModule.refresh();
    messageFilters.refresh();
    extrasModule.refreshStyles();
  },
};
