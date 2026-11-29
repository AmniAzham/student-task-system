// Supabase client for the browser.
//
// VITE_SUPABASE_ANON_KEY holds the PUBLISHABLE (anon) key. It is public by
// design: it only identifies the project, and Row Level Security decides what
// it can access. NEVER put the service-role / secret key in any VITE_* variable;
// it would be shipped to every browser. vite.config.js blocks such builds.
import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!url || !key) {
  throw new Error(
    "Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Copy .env.example to .env.local and fill them in.",
  );
}

export const supabase = createClient(url, key, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true, // handles email-confirmation and password-reset links
  },
});

/** Where Supabase email links (confirm signup, reset password) send the user back to. */
export const authRedirectUrl = () => `${window.location.origin}/`;
