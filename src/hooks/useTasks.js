import { useEffect, useState } from "react";
import { collection, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { db } from "../firebase";

/**
 * Real-time list of the signed-in user's tasks, newest first (Firestore onSnapshot).
 * Security Rules only allow this query when it is filtered by the user's own
 * uid, so a user can never subscribe to someone else's tasks.
 * Uses the composite index (uid ASC, createdAt DESC) in firestore.indexes.json.
 */
export function useTasks(uid) {
  const [state, setState] = useState({ tasks: [], loading: true, error: null });

  useEffect(() => {
    if (!uid) {
      setState({ tasks: [], loading: false, error: null });
      return undefined;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    const q = query(collection(db, "tasks"), where("uid", "==", uid), orderBy("createdAt", "desc"));
    return onSnapshot(
      q,
      (snap) => {
        setState({ tasks: snap.docs.map((d) => ({ id: d.id, ...d.data() })), loading: false, error: null });
      },
      (err) => {
        console.error("Task loading error:", err.code);
        setState({ tasks: [], loading: false, error: "Unable to load tasks. Please refresh the page." });
      },
    );
  }, [uid]);

  return state;
}
