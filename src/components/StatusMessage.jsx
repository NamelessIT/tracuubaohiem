import { AlertCircle, CheckCircle2 } from 'lucide-react';

export default function StatusMessage({ type = 'info', children }) {
  if (!children) return null;

  const Icon = type === 'success' ? CheckCircle2 : AlertCircle;

  return (
    <div className={`message ${type}`}>
      <Icon size={18} />
      <span>{children}</span>
    </div>
  );
}