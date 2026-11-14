"use client";
import { Board, type BoardCard, type BoardColumn } from "@/components/crm/board";
import { useStageDialog } from "./stage-dialog";

export function OrdersBoard({ columns, cards }: { columns: BoardColumn[]; cards: BoardCard[] }) {
  const { ask, dialog } = useStageDialog();
  return (
    <>
      <Board columns={columns} cards={cards} moveBase="/api/orders/"
        confirmMove={(card, to) => ask(card.id, to, columns.find((c) => c.key === to)?.label ?? to)} />
      {dialog}
    </>
  );
}
