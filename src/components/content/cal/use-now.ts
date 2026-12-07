'use client';
import { useEffect, useRef, useState } from 'react';

export const NOW_TICK_MS = 60_000;

/** The server's clock in ms, read again once a minute (the «now» line of the day view moves with it). */
export function useNow(nowMs: () => number): number {
  const [now, setNow] = useState(nowMs);
  const latest = useRef(nowMs);
  useEffect(() => { latest.current = nowMs; });
  useEffect(() => {
    const timer = setInterval(() => setNow(latest.current()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
