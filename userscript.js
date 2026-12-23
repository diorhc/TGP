// ==UserScript==
// @name                Telegram +
// @name:en             Telegram +
// @namespace           by
// @version             3.0.0
// @author              diorhc
// @description         Telegram Web · media of a whole chat, voice notes, albums as a ZIP with SHA-256, a pausable queue and playback controls
// @description:ru      Telegram Web · медиа всего чата, голосовые, альбомы в ZIP с SHA-256, очередь с паузой и управление видео
// @description:ar      Telegram Web · وسائط الدردشة كاملة، الرسائل الصوتية، الألبومات في ZIP مع SHA-256، قائمة انتظار قابلة للإيقاف وتحكم بالتشغيل
// @description:az      Telegram Web · bütün söhbətin mediası, səsli mesajlar, SHA-256 ilə ZIP albomlar, fasiləli növbə və video idarəsi
// @description:be      Telegram Web · медыя ўсяго чата, галасавыя, альбомы ў ZIP з SHA-256, чарга з паўзай і кіраванне відэа
// @description:bg      Telegram Web · медия от целия чат, гласови съобщения, албуми в ZIP с SHA-256, опашка с пауза и управление на видео
// @description:zh-CN   Telegram Web · 整个聊天的媒体、语音消息、带 SHA-256 的 ZIP 相册、可暂停的队列和播放控制
// @description:de      Telegram Web · Medien eines ganzen Chats, Sprachnachrichten, Alben als ZIP mit SHA-256, pausierbare Warteschlange und Wiedergabesteuerung
// @description:nl      Telegram Web · media van een hele chat, spraakberichten, albums als ZIP met SHA-256, pauzeerbare wachtrij en afspeelbediening
// @description:en      Telegram Web · media of a whole chat, voice notes, albums as a ZIP with SHA-256, a pausable queue and playback controls
// @description:es      Telegram Web · multimedia de todo un chat, notas de voz, álbumes en ZIP con SHA-256, cola con pausa y control de reproducción
// @description:fr      Telegram Web · médias d’un chat entier, messages vocaux, albums en ZIP avec SHA-256, file d’attente avec pause et contrôle de lecture
// @description:hi      Telegram Web · पूरी चैट का मीडिया, वॉइस नोट, SHA-256 के साथ ZIP एल्बम, रोकी जा सकने वाली कतार और प्लेबैक नियंत्रण
// @description:id      Telegram Web · media seluruh obrolan, pesan suara, album sebagai ZIP dengan SHA-256, antrean yang bisa dijeda dan kontrol pemutaran
// @description:it      Telegram Web · media di un’intera chat, messaggi vocali, album in ZIP con SHA-256, coda con pausa e controlli di riproduzione
// @description:ja      Telegram Web · チャット全体のメディア、ボイス、SHA-256 付き ZIP アルバム、一時停止できるキューと再生操作
// @description:kk      Telegram Web · бүкіл чаттың медиасы, дауыстық хабарлар, SHA-256 бар ZIP альбомдар, кідіртілетін кезек және бейне басқару
// @description:ko      Telegram Web · 채팅 전체 미디어, 음성 메시지, SHA-256 포함 ZIP 앨범, 일시정지 가능한 대기열과 재생 제어
// @description:ky      Telegram Web · бүт чаттын медиасы, үн билдирүүлөрү, SHA-256 менен ZIP альбомдор, тыным коюлуучу кезек жана видео башкаруу
// @description:pl      Telegram Web · multimedia całego czatu, wiadomości głosowe, albumy jako ZIP z SHA-256, kolejka z pauzą i sterowanie odtwarzaniem
// @description:pt      Telegram Web · mídia de uma conversa inteira, mensagens de voz, álbuns em ZIP com SHA-256, fila com pausa e controles de reprodução
// @description:tr      Telegram Web · tüm sohbetin medyası, sesli mesajlar, SHA-256’lı ZIP albümler, duraklatılabilir kuyruk ve oynatma denetimi
// @description:zh-TW   Telegram Web · 整個聊天的媒體、語音訊息、附 SHA-256 的 ZIP 相簿、可暫停的佇列與播放控制
// @description:uk      Telegram Web · медіа всього чату, голосові, альбоми в ZIP з SHA-256, черга з паузою та керування відео
// @description:uz      Telegram Web · butun chat mediasi, ovozli xabarlar, SHA-256 bilan ZIP albomlar, pauza qilinadigan navbat va video boshqaruvi
// @description:vi      Telegram Web · phương tiện của cả cuộc trò chuyện, tin nhắn thoại, album ZIP kèm SHA-256, hàng đợi tạm dừng được và điều khiển phát
// @noframes
// @run-at              document-idle
// @match               https://web.telegram.org/*
// @match               https://webk.telegram.org/*
// @match               https://webz.telegram.org/*
// @icon                https://www.google.com/s2/favicons?sz=64&domain=telegram.org
// @license             MIT
// @grant               unsafeWindow
// @grant               GM_setValue
// @grant               GM_getValue
// @grant               GM_download
// @grant               GM_xmlhttpRequest
// @connect             update.greasyfork.org
// @homepageURL         https://github.com/diorhc/TGP
// @supportURL          https://github.com/diorhc/TGP/discussions
// @downloadURL         https://update.greasyfork.org/scripts/537433/Telegram%20%2B.user.js
// @updateURL           https://update.greasyfork.org/scripts/537433/Telegram%20%2B.meta.js
// ==/UserScript==
