import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";

/**
 * Reads config/security to know whether email verification is required.
 * This only drives the UI. The REAL enforcement happens in Security Rules
 * and in the Cloud Functions. If the read fails, assume "required".
 */
export function useSecurityConfig(uid) {
  const [config, setConfig] = useState({ loading: true, requireEmailVerification: true });

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    getDoc(doc(db, "config", "security"))
      .then((snap) => {
        if (cancelled) return;
        const required = !(snap.exists() && snap.get("requireEmailVerification") === false);
        setConfig({ loading: false, requireEmailVerification: required });
      })
      .catch(() => !cancelled && setConfig({ loading: false, requireEmailVerification: true }));
    return () => {
      cancelled = true;
    };
  }, [uid]);

  return config;
}
