#!/usr/bin/env node
// Telegram can rename what this script relies on at any release. Once a day CI looks for
// those names in the public sources of both web clients and fails when one is gone.
const CLIENTS = {
  k: "https://raw.githubusercontent.com/morethanwords/tweb/master/src/",
  a: "https://raw.githubusercontent.com/Ajaxy/telegram-tt/master/src/",
};

/** @type {Array<["k" | "a", string, string, RegExp]>} client, file, what breaks, evidence */
const CONTRACT = [
  ["k", "lib/appImManager.ts", "page access", /MOUNT_CLASS_TO\.appImManager\s*=/],
  ["k", "lib/appDownloadManager.ts", "full-size photos", /public downloadMedia\(/],
  ["k", "lib/appDownloadManager.ts", "photo cache", /public forgetDownload\(/],
  ["k", "lib/appManagers/appMessagesManager.ts", "history listing", /public getHistory\(/],
  ["k", "lib/appManagers/appMessagesManager.ts", "message lookup", /public getMessageByPeer\(/],
  ["k", "helpers/themeController.ts", "theme switch", /public async switchTheme\(/],
  ["k", "components/appNavigationController.ts", "Escape", /public registerEscapeHandler\(/],
  ["k", "components/chat/chat.ts", "open message lookup", /public getMessage\(/],
  ["k", "lib/serviceWorker/stream.ts", "document type", /application\/octet-stream/],
  ["k", "components/emoticonsDropdown/tabs/SuperStickerRenderer.ts", "stickers", /'super-sticker'/],
  ["k", "components/gifsMasonry.ts", "GIF", /'gif'/],
  ["k", "components/chat/recording/chatRecording.ts", "voice recording", /'is-recording'/],
  ["a", "components/middle/message/Message.tsx", "message text", /'text-content'/],
  ["a", "components/common/StickerButton.tsx", "stickers", /'StickerButton'/],
  ["a", "components/common/GifButton.tsx", "GIF", /'GifButton'/],
  [
    "a",
    "components/common/Composer.tsx",
    "voice recording",
    /'main-button'[\s\S]{0,200}'recording'/,
  ],
  ["a", "components/story/StoryRibbon.tsx", "stories", /id="StoryRibbon"/],
];

async function main() {
  const files = [...new Set(CONTRACT.map(([client, file]) => CLIENTS[client] + file))];
  const sources = new Map(
    await Promise.all(
      files.map(async (url) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (!response.ok && response.status !== 404)
          throw new Error(`${url}: HTTP ${response.status}`);
        return /** @type {[string, string]} */ ([url, response.ok ? await response.text() : ""]);
      }),
    ),
  );
  const broken = CONTRACT.filter(
    ([client, file, , evidence]) => !evidence.test(sources.get(CLIENTS[client] + file) || ""),
  );
  for (const [client, file, name] of broken)
    console.error(`Web ${client.toUpperCase()} changed: ${name} (${file})`);
  if (broken.length) process.exitCode = 1;
  else console.log(`Telegram contract OK (${CONTRACT.length} checks).`);
}

main().catch((error) => {
  console.error(`Telegram contract check could not run: ${error.message}`);
  process.exitCode = 1;
});
