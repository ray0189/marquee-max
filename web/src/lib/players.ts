/**
 * Apps a film can be opened in, per platform, and the link each one understands.
 *
 * Where each format comes from:
 *  - Infuse: support.firecore.com/hc/en-us/articles/215090997. VidHub: vidhub.okaapps.com/3rd-party-app-integration.
 *  - VLC (iOS), Outplayer, IINA: as used by Stremio (stremio-core, deep_links/mod.rs).
 *  - SenPlayer, nPlayer, Fileball: as used by bpking1/embyExternalUrl.
 *  - Android: an ACTION_VIEW intent with the app's package. The "position" (int, milliseconds) and "title" extras were
 *    checked in the source of mpv, mpvKt, mpvEx, Next Player, Just Player and Nova, and in VLC's and MX Player's docs.
 */
import { device, type OS } from "./device";
import { prefs } from "./prefs";

export interface OpenRequest {
  /** Full address of the original file. */
  url: string;
  title: string;
  filename: string;
  /** Seconds. */
  position: number;
  origin: string;
}

export interface ExternalApp {
  id: string;
  name: string;
  /** Starts at the position it is given. */
  resumes: boolean;
  /** Reopens Marquee with the position when the video is closed. */
  reports: boolean;
  /** Where to get it. */
  install?: string;
  /** null: no link to open, the viewer copies the address instead. */
  link: ((r: OpenRequest) => string) | null;
}

const enc = encodeURIComponent;
const query = (q: Record<string, string | number | null>) =>
  Object.entries(q).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${enc(String(v))}`).join("&");
const at = (r: OpenRequest) => (r.position > 5 ? Math.floor(r.position) : null);

const callback = (base: string) => (r: OpenRequest) =>
  `${base}?${query({ url: r.url, position: at(r), filename: r.filename, "x-success": `${r.origin}/played`, "x-error": `${r.origin}/played/failed` })}`;

/** Chrome's intent: link. Without a package, Android shows its own list of video apps. */
export function intentLink(r: OpenRequest, pkg: string | null, extras: boolean): string {
  const u = new URL(r.url);
  const pos = at(r);
  const parts = [
    `scheme=${u.protocol.slice(0, -1)}`, // http on a home network, https elsewhere
    "action=android.intent.action.VIEW",
    "type=video/*",
    pkg && `package=${pkg}`,
    extras && `S.title=${enc(r.title)}`,
    extras && pos !== null && `i.position=${pos * 1000}`,
  ].filter(Boolean);
  return `intent://${u.host}${u.pathname}${u.search}#Intent;${parts.join(";")};end`;
}

const appStore = (id: number) => `https://apps.apple.com/app/id${id}`;
const play = (pkg: string) => `https://play.google.com/store/apps/details?id=${pkg}`;
const android = (id: string, name: string, pkg: string, o: { extras?: boolean; install?: string } = {}): ExternalApp => {
  const extras = o.extras ?? true;
  return { id, name, resumes: extras, reports: false, install: o.install ?? play(pkg), link: (r) => intentLink(r, pkg, extras) };
};

const infuse: ExternalApp = { id: "infuse", name: "Infuse", resumes: true, reports: true, install: appStore(1136220934), link: callback("infuse://x-callback-url/play") };
const vidhub: ExternalApp = { id: "vidhub", name: "VidHub", resumes: true, reports: true, install: appStore(1659622164), link: callback("open-vidhub://x-callback-url/play") };
const copy: ExternalApp = { id: "copy", name: "Another app (copy the link)", resumes: false, reports: false, link: null };
const basic = { resumes: false, reports: false };

const APPS: Partial<Record<OS, ExternalApp[]>> = {
  ios: [
    infuse,
    vidhub,
    { ...basic, id: "vlc", name: "VLC", install: appStore(650377962), link: (r) => `vlc-x-callback://x-callback-url/stream?${query({ url: r.url })}` },
    { ...basic, id: "outplayer", name: "Outplayer", install: appStore(1449923287), link: (r) => r.url.replace(/^https?:/, "outplayer:") },
    { ...basic, id: "senplayer", name: "SenPlayer", install: appStore(6443975850), link: (r) => `SenPlayer://x-callback-url/play?${query({ url: r.url })}` },
    { ...basic, id: "nplayer", name: "nPlayer", install: appStore(1116905928), link: (r) => `nplayer-${r.url}` },
    { ...basic, id: "fileball", name: "Fileball", link: (r) => `filebox://play?${query({ url: r.url })}` },
    copy,
  ],
  android: [
    android("vlc", "VLC", "org.videolan.vlc"),
    android("mx", "MX Player", "com.mxtech.videoplayer.ad"),
    android("mxpro", "MX Player Pro", "com.mxtech.videoplayer.pro"),
    android("just", "Just Player", "com.brouken.player"),
    android("next", "Next Player", "dev.anilbeesetti.nextplayer"),
    android("mpv", "mpv", "is.xyz.mpv"),
    android("mpvkt", "mpvKt", "live.mehiz.mpvkt", { install: "https://github.com/abdallahmehiz/mpvKt/releases" }),
    android("mpvex", "mpvEx", "app.marlboroadvance.mpvex", { install: "https://github.com/marlboro-advance/mpvEx/releases" }),
    android("nova", "Nova Video Player", "org.courville.nova"),
    android("kodi", "Kodi", "org.xbmc.kodi", { extras: false }),
    { id: "choose", name: "Ask Android every time", resumes: true, reports: false, link: (r) => intentLink(r, null, true) },
    copy,
  ],
  mac: [
    infuse,
    vidhub,
    { ...basic, id: "iina", name: "IINA", install: "https://iina.io", link: (r) => `iina://weblink?${query({ url: r.url })}` },
    copy,
  ],
};

/** Apps offered on this device. Computers without an app list can still copy the link. */
export const externalApps = (): ExternalApp[] => APPS[device().os] ?? [copy];

export const BROWSER = "browser";
/** "browser", an app's id, or "ask" when a phone or tablet hasn't chosen yet (computers start in the browser). */
export function playerChoice(): string {
  const saved = prefs().player;
  if (saved === BROWSER || externalApps().some((a) => a.id === saved)) return saved as string;
  return ["ios", "android"].includes(device().os) ? "ask" : BROWSER;
}
export const appFor = (choice: string): ExternalApp | null => externalApps().find((a) => a.id === choice) ?? null;
