import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { supabase } from "./supabase";
import { useTasks } from "./hooks/useTasks";
import Login from "./pages/Login.jsx";
import VerifyEmail from "./pages/VerifyEmail.jsx";
import ResetPassword from "./pages/ResetPassword.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import TasksPage from "./pages/TasksPage.jsx";
import Profile from "./pages/Profile.jsx";
import Layout from "./components/Layout.jsx";
import Spinner from "./components/Spinner.jsx";

// A password-reset email link lands here with "type=recovery" in the URL hash.
// Read it at startup, before the Supabase client cleans up the URL.
const openedFromRecoveryLink = /(^|[#&])type=recovery(&|$)/.test(window.location.hash);

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [recovering, setRecovering] = useState(openedFromRecoveryLink);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setChecking(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") setRecovering(true);
      if (event === "SIGNED_OUT") setRecovering(false);
      setUser(session?.user ?? null);
      setChecking(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  if (checking) {
    return <Spinner fullScreen label="Loading..." />;
  }

  if (!user) {
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    );
  }

  if (recovering) {
    return <ResetPassword user={user} onDone={() => setRecovering(false)} />;
  }

  // UI gate only; the Edge Functions independently reject unconfirmed users.
  if (!user.email_confirmed_at) {
    return <VerifyEmail user={user} />;
  }

  return <SignedInApp user={user} />;
}

function SignedInApp({ user }) {
  const taskState = useTasks(user.id);

  return (
    <Layout user={user}>
      <Routes>
        <Route path="/" element={<Dashboard user={user} taskState={taskState} />} />
        <Route path="/tasks" element={<TasksPage taskState={taskState} />} />
        <Route path="/profile" element={<Profile user={user} taskState={taskState} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
