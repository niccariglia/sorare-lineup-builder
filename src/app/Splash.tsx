"use client";

import { useEffect, useState } from "react";

/** Opening animation: the Gimme5 hand pops in and waves, then fades out. Once per browser tab. */
export function Splash() {
  const [show, setShow] = useState(true);
  useEffect(() => {
    let seen = false;
    try {
      seen = sessionStorage.getItem("g5-splash") === "1";
      sessionStorage.setItem("g5-splash", "1");
    } catch {}
    const t = setTimeout(() => setShow(false), seen ? 0 : 1900);
    return () => clearTimeout(t);
  }, []);
  if (!show) return null;
  return (
    <div className="splash" aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/mark.svg" alt="" className="splashmark" />
      <div className="splashword">
        gimme<span>5</span>
      </div>
    </div>
  );
}
