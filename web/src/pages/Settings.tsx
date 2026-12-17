import { useState } from "react";
import { PlayerPicker } from "../components/PlayerPicker";
import { playerChoice } from "../lib/players";
import { setPrefs } from "../lib/prefs";

export default function Settings() {
  const [choice, setChoice] = useState(playerChoice);
  return (
    <div className="mx-auto max-w-xl px-5 pb-32 pt-28">
      <h1 className="font-display text-3xl font-bold">Settings</h1>
      <h2 className="mt-8 text-base font-semibold">Where films and series play</h2>
      <p className="mb-4 mt-1 text-sm text-bone-dim">
        Saved on this device only, so your phone and laptop can differ. Other apps get the original file, which needs the
        app installed and a connection fast enough for it.
      </p>
      <PlayerPicker
        value={choice}
        onPick={(c) => {
          setPrefs({ player: c });
          setChoice(c);
        }}
      />
    </div>
  );
}
