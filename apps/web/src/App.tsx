import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router';
import { Layout } from './components/Layout';
import { RealtimeProvider } from './lib/realtime';
import { useSession } from './lib/session';
import { AdminPage } from './pages/Admin';
import { AnnouncementsPage } from './pages/Announcements';
import { ApplyPage } from './pages/Apply';
import { ApplicationsPage } from './pages/businesses/Applications';
import { BusinessesPage } from './pages/businesses/BusinessesPage';
import { BusinessPage } from './pages/businesses/BusinessPage';
import { CoverAdminPage } from './pages/Cover';
import { DirectoryPage } from './pages/Directory';
import { FizzPage } from './pages/Fizz';
import { FormFillPage, FormsPage } from './pages/Forms';
import { FormResponsesPage } from './pages/FormsAdmin';
import { HomePage } from './pages/Home';
import { ArticlePage, KnowledgePage } from './pages/Knowledge';
import { LocationsPage } from './pages/Locations';
import { MessagesPage } from './pages/Messages';
import { MyBusinessPage } from './pages/MyBusiness';
import { MyShiftsPage } from './pages/MyShifts';
import { NotificationsPage } from './pages/Notifications';
import { ProfilePage } from './pages/Profile';
import { RostersPage } from './pages/rosters/RostersPage';
import { SearchPage } from './pages/Search';
import { SignInPage } from './pages/SignIn';
import { SpacesPage } from './pages/SpacesPage';
import { SystemStatusPage } from './pages/SystemStatus';
import { TasksPage } from './pages/Tasks';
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
  { path: '/apply', element: <ApplyPage /> },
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
      { path: '/shifts', element: <MyShiftsPage /> },
      { path: '/business', element: <MyBusinessPage /> },
      { path: '/fizz', element: <FizzPage /> },
      { path: '/businesses/applications', element: <ApplicationsPage /> },
      { path: '/spaces', element: <SpacesPage /> },
      { path: '/status', element: <SystemStatusPage /> },
      { path: '/rosters', element: <RostersPage /> },
      { path: '/cover', element: <CoverAdminPage /> },
      { path: '/locations', element: <LocationsPage /> },
      { path: '/businesses', element: <BusinessesPage /> },
      { path: '/businesses/:id', element: <BusinessPage /> },
      { path: '/announcements', element: <AnnouncementsPage /> },
      { path: '/knowledge', element: <KnowledgePage /> },
      { path: '/knowledge/:id', element: <ArticlePage /> },
      { path: '/forms', element: <FormsPage /> },
      { path: '/forms/sent/:id', element: <FormResponsesPage /> },
      { path: '/forms/:id', element: <FormFillPage /> },
      { path: '/tasks', element: <TasksPage /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
