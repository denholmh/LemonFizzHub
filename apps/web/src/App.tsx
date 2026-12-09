import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router';
import { Layout } from './components/Layout';
import { RealtimeProvider } from './lib/realtime';
import { useSession } from './lib/session';
import { AdminPage } from './pages/Admin';
import { DirectoryPage } from './pages/Directory';
import { HomePage } from './pages/Home';
import { MessagesPage } from './pages/Messages';
import { NotificationsPage } from './pages/Notifications';
import { PlannedPage } from './pages/Planned';
import { ProfilePage } from './pages/Profile';
import { SearchPage } from './pages/Search';
import { SignInPage } from './pages/SignIn';
import { VerifyPage } from './pages/Verify';

function RequireSignedIn() {
  const { state } = useSession();
  if (state.status === 'loading') {
    return (
      <div className="center-screen" role="status">
        <span className="spinner" />
        <span className="visually-hidden">Loading</span>
      </div>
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
      { path: '/search', element: <SearchPage /> },
      { path: '/notifications', element: <NotificationsPage /> },
      { path: '/directory', element: <DirectoryPage /> },
      { path: '/profile', element: <ProfilePage /> },
      { path: '/admin', element: <AdminPage /> },
      { path: '/shifts', element: <PlannedPage area="shifts" /> },
      { path: '/rosters', element: <PlannedPage area="rosters" /> },
      { path: '/announcements', element: <PlannedPage area="announcements" /> },
      { path: '/knowledge', element: <PlannedPage area="knowledge" /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
