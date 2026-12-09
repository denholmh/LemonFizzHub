import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router';
import { Layout } from './components/Layout';
import { RealtimeProvider } from './lib/realtime';
import { useSession } from './lib/session';
import { DirectoryPage } from './pages/Directory';
import { HomePage } from './pages/Home';
import { MessagesPage } from './pages/Messages';
import { PlannedPage } from './pages/Planned';
import { SignInPage } from './pages/SignIn';
import { VerifyPage } from './pages/Verify';

function RequireSignedIn() {
  const { state } = useSession();
  if (state.status === 'loading') {
    return (
      <p className="center-screen" role="status">
        Loading…
      </p>
    );
  }
  if (state.status === 'signed-out') return <Navigate to="/sign-in" replace />;
  return (
    <RealtimeProvider>
      <Layout>
        <Outlet />
      </Layout>
    </RealtimeProvider>
  );
}

const router = createBrowserRouter([
  { path: '/sign-in', element: <SignInPage /> },
  { path: '/auth/verify', element: <VerifyPage /> },
  {
    element: <RequireSignedIn />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/messages', element: <MessagesPage /> },
      { path: '/messages/:conversationId', element: <MessagesPage /> },
      { path: '/directory', element: <DirectoryPage /> },
      { path: '/shifts', element: <PlannedPage area="shifts" /> },
      { path: '/rosters', element: <PlannedPage area="rosters" /> },
      { path: '/knowledge', element: <PlannedPage area="knowledge" /> },
      { path: '/admin', element: <PlannedPage area="admin" /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
