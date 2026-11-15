"use client";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import type { ItemCard } from "@/lib/lab/board";

export type CardData = ItemCard & { aiAvailable: boolean };

/** Loads `/api/lab/:id` and reloads after an action. */
export function useCard(id: string, initial?: CardData) {
  const [card, setCard] = useState<CardData | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try { setCard(await api<CardData>(`/api/lab/${id}`)); setError(null); } catch (e) { setError(errorMessage(e)); }
  }, [id]);
  useEffect(() => { if (!initial) void reload(); }, [initial, reload]);
  return { card, error, reload, setCard };
}
