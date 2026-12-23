# Security and privacy

Report issues affecting the latest release privately through the [project security page](https://github.com/diorhc/TGP/security). Leave out real chat URLs, authentication data, user names, private attachments and unredacted logs.

## Runtime boundaries

- The userscript runs at document idle on the three Telegram Web hosts listed in the metadata. The page window bridge is used to obtain the native save picker.
- All 25 translation files are included at build time. No remote translation code or dictionary is fetched at startup. The userscript manager handles the metadata icon and background auto-updates; clicking "Check updates" sends a user-initiated request for the `.meta.js` header at `update.greasyfork.org` via `GM_xmlhttpRequest`.
- Media transfers use HTTPS for the current origin or allowed Telegram hosts, same-origin Blob URLs, or selected raster image data URLs. The queue rejects redirects. A manager may handle a local Blob with GM_download when a save dialog is requested.
- UI strings and reports are rendered with DOM APIs. Settings imports have a size limit, a field allowlist and type checks. CSV logs contain names and error details, even though the diagnostic summary omits both. Review CSV files before sharing.
- Reports are user-initiated. The GitHub button passes a draft title and body in the URL, which may appear in browser history. The separate email field is omitted for GitHub. Debug data is opt-in and includes the site origin, browser and normalized preferences.
- Settings and up to 300 playback positions use localStorage, with GM storage and memory as fallbacks. A resume entry in the site's IndexedDB can include the URL, validators and partial media. Eligible checkpoints are limited to 128 MiB per transfer. Startup cleanup rejects invalid entries, expires entries after 24 hours and keeps at most 50 recent valid records. This is not encrypted storage or a guarantee of immediate deletion while the page is closed.
- Resume data is also limited to 256 MiB across eligible records. Only audio and video HTTPS checkpoints with strong ETags are eligible. Turning resume off requests deletion. A browser storage failure may prevent removal. Clearing the cache does not cancel running jobs, which may create new checkpoints if caching remains enabled.
- OPFS staging uses the site storage area `tel-plus-tmp` when supported. These temporary files are separate from the resume cache. The script attempts immediate cleanup on handled failures and schedules deletion after handoff. A forced shutdown can leave temporary files. To bound that, every staged part carries its creation time in the file name and is swept once per page session when it is older than 24 hours; parts from the current session and recent parts of other tabs are kept. Avoid clearing all Telegram site data to clean up one file.
- Saving a chat into a folder uses the File System Access API with a folder the user picks. While an export is unfinished, IndexedDB `tel_plus_folders` keeps the folder handle, the chat ID and the chat title so it can be continued; the browser asks for access again. The entry is removed when the export finishes. The folder's `index.json` holds message IDs, dates, author names and captions in plain text.
- Message filter rules are stored with the settings in plain text and are left out of diagnostics reports. An exported settings file contains them.
- The release build omits the test hook. Shadow DOM isolates styles, while the host page can still inspect the rendered interface. Treat script logs and filenames as private.
- Temporary object URLs for transfers are scheduled for revocation 30 seconds after handoff. A successful browser handoff cannot confirm a physical file write.

## Album review and integrity

- The review derives names from the selected DOM. A selected Blob photo is fetched only after confirmation. Opening deferred items is a separate action that can affect selection and playback. For a stream candidate from page timing, the document ID must match. Unresolved items can be skipped only after the partial-result prompt.
- Temporary copies of viewer images are retained while a task can be retried. Dismissing failed tasks releases them. The optional ZIP runs in memory without resume checkpoints. Numbered paths and the local manifest omit original names, URLs and chat identifiers. Underlying media bytes, including embedded metadata, are unchanged. Neither the ZIP nor the hashes supply encryption or proof of origin.
- Queue event history and developer CSV omit source filenames and raw failure messages. They still contain timestamps, task IDs, media categories and outcome details. Check any report before sharing it.
