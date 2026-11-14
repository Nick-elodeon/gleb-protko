"use client";
import { Board, type BoardCard, type BoardColumn } from "@/components/crm/board";
import { useStageDialog } from "./stage-dialog";

export function OrdersBoard({ columns, cards }: { columns: BoardColumn[]; cards: BoardCard[] }) {
  const { ask, dialog } = useStageDialog();
  // Board держит копию карточек в своём состоянии: при смене набора (вид заказов, направление, router.refresh) пересоздаём его (QA P0-1).
  const signature = cards.map((c) => `${c.id}:${c.stage}`).join("|") + "#" + columns.map((c) => c.key).join(",");
  return (
    <>
      <Board key={signature} columns={columns} cards={cards} moveBase="/api/orders/"
        confirmMove={(card, to) => ask(card.id, to, columns.find((c) => c.key === to)?.label ?? to)} />
      {dialog}
    </>
  );
}
