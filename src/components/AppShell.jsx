import { GraduationCap } from 'lucide-react';

export default function AppShell({ children, title = 'Tra cứu sinh viên', subtitle = 'Phòng học vụ' }) {
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" aria-label={title}>
          <span className="brand-mark">
            <GraduationCap size={22} />
          </span>
          <span>
            <strong>{title}</strong>
            <small>{subtitle}</small>
          </span>
        </div>
      </header>

      {children}
    </div>
  );
}
