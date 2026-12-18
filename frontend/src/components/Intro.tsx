import { useEffect, useRef, useState, type CSSProperties } from "react";
import { prefersReducedMotion } from "./ui";

const STATUS = ["Minting keys in your browser", "Sealing every envelope", "Erasing the master list"];
const WORDS = ["SECRET", "SANTA"];

/**
 * Opening sequence.
 * 0.0s  the seal presses out of the surface, ripples spread
 * 0.5s  the gold ring starts filling (it is the loader)
 * 0.9s  letter tiles rise one by one
 * 2.4s  the tiles press in a wave while the status line cycles
 * 3.0s  the seal stamps
 * 3.5s  the surface splits like an envelope and the app is revealed
 */
export default function Intro({ onReveal, onDone }: { onReveal: () => void; onDone: () => void }) {
  const [status, setStatus] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const cbs = useRef({ onReveal, onDone });
  cbs.current = { onReveal, onDone };
  const timers = useRef<number[]>([]);
  const left = useRef(false);

  const leave = () => {
    if (left.current) return;
    left.current = true;
    timers.current.forEach((t) => window.clearTimeout(t));
    setLeaving(true);
    cbs.current.onReveal();
    timers.current = [window.setTimeout(() => cbs.current.onDone(), prefersReducedMotion() ? 60 : 1000)];
  };

  useEffect(() => {
    const t = prefersReducedMotion() ? [100, 200, 450] : [2200, 2850, 3500];
    timers.current = [
      window.setTimeout(() => setStatus(1), t[0]),
      window.setTimeout(() => setStatus(2), t[1]),
      window.setTimeout(leave, t[2]),
    ];
    return () => timers.current.forEach((x) => window.clearTimeout(x));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  let index = 0;

  return (
    <div className={`intro${leaving ? " is-leaving" : ""}`}>
      <div className="intro-panel is-top" />
      <div className="intro-panel is-bottom" />
      <div className="intro-sweep" />

      <div className="intro-stage">
        <div className="intro-seal" aria-hidden="true">
          <span className="intro-ripple" style={{ animationDelay: "0.5s" }} />
          <span className="intro-ripple" style={{ animationDelay: "1.3s" }} />
          <span className="intro-ripple" style={{ animationDelay: "2.1s" }} />
          <div className="intro-disc">
            <div className="intro-disc-well">
              <svg className="intro-ring" viewBox="0 0 100 100">
                <circle className="track" cx="50" cy="50" r="46" />
                <circle className="fill" cx="50" cy="50" r="46" />
              </svg>
              <div className="intro-core">S</div>
            </div>
          </div>
        </div>

        <h1
          className="relative z-10 mt-11 flex flex-col items-center gap-2.5 md:flex-row md:gap-7"
          aria-label="Secret Santa"
        >
          {WORDS.map((word) => (
            <span key={word} className="flex gap-2" aria-hidden="true">
              {word.split("").map((ch) => {
                const i = index++;
                return (
                  <span key={i} className="intro-key" style={{ "--i": i } as CSSProperties}>
                    {ch}
                  </span>
                );
              })}
            </span>
          ))}
        </h1>

        <p className="intro-sub relative z-10">The Exchange Protocol</p>
        <p className="intro-status relative z-10" aria-live="polite">
          <span key={status}>{STATUS[status]}</span>
        </p>
      </div>

      <button type="button" onClick={leave} className="btn btn-sm intro-skip">
        Skip intro
      </button>
    </div>
  );
}
