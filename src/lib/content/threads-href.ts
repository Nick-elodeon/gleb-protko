/** «Открыть в Ленте Threads» — the week of the idea's day (the Threads page reads `?w=`). One link for «Список идей», the plan's idea window and the calendar panel. */
export const threadsHref = (date?: string | null): string => (date ? `/content/threads?w=${date}` : "/content/threads");
