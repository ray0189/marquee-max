import { Check, Download } from "lucide-react";
import { device } from "../lib/device";
import { BROWSER, externalApps, type ExternalApp } from "../lib/players";

const about = (a: ExternalApp) =>
  !a.link ? "Paste it into any player that opens web addresses"
  : a.reports ? "Starts where you left off and saves your place"
  : a.resumes ? "Starts where you left off, then asks where you stopped"
  : "Starts from the beginning, then asks where you stopped";

/** Every player available on this device. Used by Settings and the first time Play is pressed on a phone. */
export function PlayerPicker({ value, onPick }: { value: string; onPick: (choice: string) => void }) {
  const rows = [
    { id: BROWSER, name: "In the browser", note: `Plays here in ${device().label.split(" · ")[1] ?? "this browser"}, nothing to install`, install: undefined as string | undefined },
    ...externalApps().map((a) => ({ id: a.id, name: a.name, note: about(a), install: a.install })),
  ];
  return (
    <ul className="space-y-2" aria-label="Players">
      {rows.map((r) => {
        const on = r.id === value;
        return (
          <li key={r.id} className={`flex items-stretch rounded-2xl border transition ${on ? "border-white/40 bg-white/[0.1]" : "border-white/[0.06] bg-white/[0.04] hover:bg-white/[0.08]"}`}>
            <button aria-pressed={on} onClick={() => onPick(r.id)} className="flex min-w-0 flex-1 items-center gap-3 p-3.5 text-left">
              <span className={`grid size-5 shrink-0 place-items-center rounded-full border ${on ? "border-white bg-white text-black" : "border-white/30"}`}>{on && <Check size={13} strokeWidth={3} />}</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-bone">{r.name}</span>
                <span className="block text-xs text-bone-mute">{r.note}</span>
              </span>
            </button>
            {r.install && (
              <a href={r.install} target="_blank" rel="noreferrer" aria-label={`Get ${r.name}`} title={`Get ${r.name}`} className="grid w-12 shrink-0 place-items-center text-bone-mute hover:text-bone">
                <Download size={17} />
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
