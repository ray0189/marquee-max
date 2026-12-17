/**
 * The viewer's playback choices on this device: the one place they are stored (see docs/adr/001-preferences.md).
 * Every read and write tolerates storage being unavailable (private mode, blocked site data).
 */
export interface Prefs {
  /** Two-letter audio language. English unless the viewer picked another one. */
  audioLang: string;
  /** Two-letter subtitle language turned on last time, or null for subtitles off. */
  subLang: string | null;
  /** Player chosen on this device: "browser" or an app id from lib/players.ts. null: not chosen yet. */
  player: string | null;
}

const KEY = "mq_prefs_v1";
const LEGACY_AUDIO = "mq_audio_lang_v2"; // the audio choice older versions saved on its own
const DEFAULTS: Prefs = { audioLang: "en", subLang: null, player: null };

function read(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) };
    const legacy = localStorage.getItem(LEGACY_AUDIO);
    return legacy ? { ...DEFAULTS, audioLang: legacy } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

export const prefs = (): Prefs => read();

export function setPrefs(change: Partial<Prefs>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), ...change }));
  } catch {
    /* private mode: the choice lasts for this page only */
  }
}
