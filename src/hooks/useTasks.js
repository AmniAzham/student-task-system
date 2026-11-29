import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { db } from "../firebase";

const millis = (t) => (typeof t?.toMillis === "function" ? t.toMillis() : 0);

/**
 * Real-time list of the signed-in user's tasks, newest first (Firestore onSnapshot).
 * Security Rules only allow this query when it is filtered by the user's own
 * uid, so a user can never subscribe to someone else's tasks.
 * Sorting happens here (max 100 tasks per user), so the query needs no
 * composite index in Firestore.
 */
export function useTasks(uid) {
  const [state, setState] = useState({ tasks: [], loading: true, error: null });

  useEffect(() => {
    if (!uid) {
      setState({ tasks: [], loading: false, error: null });
      return undefined;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    const q = query(collection(db, "tasks"), where("uid", "==", uid));
    return onSnapshot(
      q,
      (snap) => {
        const tasks = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => millis(b.createdAt) - millis(a.createdAt));
        setState({ tasks, loading: false, error: null });
      },
      (err) => {
        console.error("Task loading error:", err.code);
        setState({ tasks: [], loading: false, error: "Unable to load tasks. Please refresh the page." });
      },
    );
  }, [uid]);

  return state;
}
