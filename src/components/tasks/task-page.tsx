"use client";
import { useCallback, useState } from "react";
import { taskApi } from "./api";
import { TaskCardBody, type TaskCardData } from "./task-card";
import type { Person } from "./types";

/** Page version of the task card (`/tasks/N`): same body as the Sheet, sticky composer. */
export function TaskPage({ initial, people, isManager }: { initial: TaskCardData; people: Person[]; isManager: boolean }) {
  const [data, setData] = useState(initial);
  const reload = useCallback(async () => { setData(await taskApi<TaskCardData>(`/api/tasks/${initial.task.id}`, "GET")); }, [initial.task.id]);
  const t = data.task;
  return (
    <div className="mx-auto max-w-3xl">
      <TaskCardBody data={data} people={people} reload={reload} page isManager={isManager} />
    </div>
  );
}
