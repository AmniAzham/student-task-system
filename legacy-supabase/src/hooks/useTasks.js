import { useEffect, useState } from "react";
import { supabase } from "../supabase";

const COLUMNS = "id, user_id, title, completed, created_at, updated_at";

/**
 * Real-time list of the signed-in user's tasks, newest first.
 * RLS guarantees the query and the Realtime stream only ever contain rows
 * where user_id = auth.uid(); the user_id filter below is just for efficiency.
 */
export function useTasks(uid) {
  const [state, setState] = useState({ tasks: [], loading: true, error: null });

  useEffect(() => {
    if (!uid) {
      setState({ tasks: [], loading: false, error: null });
      return undefined;
    }

    let active = true;
    let latest = 0; // ignore out-of-order responses

    const loadTasks = async () => {
      const ticket = ++latest;
      const { data, error } = await supabase
        .from("tasks")
        .select(COLUMNS)
        .eq("user_id", uid)
        .order("created_at", { ascending: false });

      if (!active || ticket !== latest) return;
      if (error) {
        console.error("Task loading error:", error.code);
        setState((s) => ({ ...s, loading: false, error: "Unable to load tasks. Please refresh the page." }));
        return;
      }
      setState({ tasks: data ?? [], loading: false, error: null });
    };

    loadTasks();

    const channel = supabase
      .channel(`tasks-${uid}-${crypto.randomUUID()}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tasks", filter: `user_id=eq.${uid}` },
        () => loadTasks(),
      )
      // Realtime cannot filter DELETE events by column, so listen to them
      // separately and only drop rows we actually have.
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "tasks" }, (payload) => {
        const id = payload.old?.id;
        if (!id || !active) return;
        setState((s) =>
          s.tasks.some((t) => t.id === id) ? { ...s, tasks: s.tasks.filter((t) => t.id !== id) } : s,
        );
      })
      .subscribe((status) => {
        // Re-sync after (re)connecting so nothing missed while offline is lost.
        if (status === "SUBSCRIBED") loadTasks();
      });

    // Our own writes (via Edge Functions) also trigger an immediate refresh.
    window.addEventListener("tasks:changed", loadTasks);

    return () => {
      active = false;
      window.removeEventListener("tasks:changed", loadTasks);
      supabase.removeChannel(channel);
    };
  }, [uid]);

  return state;
}
