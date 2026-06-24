import AdminPage from './pages/AdminPage.jsx';
import ClientPage from './pages/ClientPage.jsx';

export default function App() {
  const path = window.location.pathname.toLowerCase();

  if (path.startsWith('/admin')) {
    return <AdminPage />;
  }

  return <ClientPage />;
}