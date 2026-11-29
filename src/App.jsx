import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "./firebase";
import { useTasks } from "./hooks/useTasks";
import Login from "./pages/Login.jsx";
import VerifyEmail from "./pages/VerifyEmail.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import TasksPage from "./pages/TasksPage.jsx";
import Profile from "./pages/Profile.jsx";
import Layout from "./components/Layout.jsx";
import Spinner from "./components/Spinner.jsx";

export default function App() {
  const [user, setUser] = useState(undefined); // undefined = still checking
  const [, setVersion] = useState(0); // re-render after user.reload()

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u)), []);

  if (user === undefined) {
    return <Spinner fullScreen label="Loading..." />;
  }

  if (!user) {
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    );
  }

  // UI gate only. The real enforcement: Firestore rules refuse reads and the
  // Edge Functions refuse writes for unverified accounts.
  if (!user.emailVerified) {
    return <VerifyEmail user={user} onVerified={() => setVersion((v) => v + 1)} />;
  }

  return <SignedInApp user={user} />;
}

function SignedInApp({ user }) {
  const taskState = useTasks(user.uid);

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
