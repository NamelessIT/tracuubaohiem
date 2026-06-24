import { KeyRound, Loader2, RefreshCw, ScrollText, Trash2, UserPlus, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import StatusMessage from './StatusMessage.jsx';
import { csrfHeaders, requestJson } from '../lib/api.js';
import { useActionLock } from '../lib/hooks.js';

function formatDate(value) {
  if (!value) return '-';
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(new Date(value));
}

const ACTION_LABELS = {
  'auth.login.success': 'Đăng nhập',
  'auth.login.failed': 'Đăng nhập thất bại',
  'auth.logout': 'Đăng xuất',
  'category.create': 'Tạo mục',
  'category.delete': 'Xóa mục',
  'student.import': 'Import sinh viên',
  'student.upsert': 'Thêm/sửa sinh viên',
  'student.delete': 'Xóa sinh viên',
  'user.create': 'Tạo người dùng',
  'user.delete': 'Xóa người dùng',
  'user.password-reset': 'Đổi mật khẩu'
};

export default function SystemAdminPanel({ currentUsername }) {
  const [users, setUsers] = useState([]);
  const [userForm, setUserForm] = useState({ username: '', password: '', role: 'staff' });
  const [userMessage, setUserMessage] = useState('');
  const [userMessageType, setUserMessageType] = useState('info');

  const [audit, setAudit] = useState([]);
  const [auditCursor, setAuditCursor] = useState(null);
  const [busy, setBusy] = useState('');
  const lockAction = useActionLock();

  useEffect(() => {
    loadUsers();
    loadAudit({ append: false });
  }, []);

  async function loadUsers() {
    try {
      const payload = await requestJson('/api/admin/users');
      setUsers(payload.users || []);
    } catch (error) {
      setUserMessageType('error');
      setUserMessage(error.message);
    }
  }

  async function loadAudit({ cursor = '', append = false } = {}) {
    setBusy('audit');
    try {
      const params = new URLSearchParams({ limit: '30' });
      if (cursor) params.set('cursor', cursor);
      const payload = await requestJson(`/api/admin/audit?${params.toString()}`);
      setAudit((current) => (append ? [...current, ...(payload.entries || [])] : payload.entries || []));
      setAuditCursor(payload.nextCursor || null);
    } catch (error) {
      setUserMessageType('error');
      setUserMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleCreateUser(event) {
    event.preventDefault();
    const username = userForm.username.trim();
    if (username.length < 3 || userForm.password.length < 6) {
      setUserMessageType('error');
      setUserMessage('Tên đăng nhập ≥ 3 ký tự và mật khẩu ≥ 6 ký tự.');
      return;
    }

    setBusy('create-user');
    setUserMessage('');
    try {
      const payload = await requestJson('/api/admin/users', {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify({ username, password: userForm.password, role: userForm.role })
      });
      setUserMessageType('success');
      setUserMessage(`Đã tạo người dùng "${payload.user.username}" (${payload.user.role}).`);
      setUserForm({ username: '', password: '', role: 'staff' });
      await loadUsers();
      await loadAudit({ append: false });
    } catch (error) {
      setUserMessageType('error');
      setUserMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleDeleteUser(user) {
    if (!confirm(`Xóa người dùng "${user.username}"?`)) return;

    setBusy(`delete-user-${user.id}`);
    setUserMessage('');
    try {
      await requestJson(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'DELETE',
        headers: csrfHeaders()
      });
      setUserMessageType('success');
      setUserMessage(`Đã xóa người dùng "${user.username}".`);
      await loadUsers();
      await loadAudit({ append: false });
    } catch (error) {
      setUserMessageType('error');
      setUserMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="admin-grid" aria-label="Quản trị hệ thống">
      <div className="tool-panel">
        <div className="panel-title">
          <Users size={20} />
          <h2>Người dùng &amp; phân quyền</h2>
        </div>

        <form onSubmit={lockAction(handleCreateUser)} className="student-form">
          <label className="input-label">
            <span>Tên đăng nhập *</span>
            <input
              value={userForm.username}
              onChange={(event) => setUserForm((current) => ({ ...current, username: event.target.value }))}
              autoComplete="off"
            />
          </label>
          <label className="input-label">
            <span>Mật khẩu *</span>
            <input
              type="password"
              value={userForm.password}
              onChange={(event) => setUserForm((current) => ({ ...current, password: event.target.value }))}
              autoComplete="new-password"
            />
          </label>
          <label className="input-label">
            <span>Vai trò</span>
            <select
              value={userForm.role}
              onChange={(event) => setUserForm((current) => ({ ...current, role: event.target.value }))}
            >
              <option value="staff">Học vụ (staff) — quản lý mục/sinh viên</option>
              <option value="admin">Quản trị (admin) — toàn quyền + người dùng</option>
            </select>
          </label>
          <div className="form-actions">
            <button className="primary-button" type="submit" disabled={Boolean(busy)}>
              {busy === 'create-user' ? <Loader2 className="spin" size={18} /> : <UserPlus size={18} />}
              Tạo người dùng
            </button>
          </div>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Tên đăng nhập</th>
                <th>Vai trò</th>
                <th>Tạo lúc</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>
                    {user.username}
                    {user.username === currentUsername ? ' (bạn)' : ''}
                  </td>
                  <td>{user.role === 'admin' ? 'Quản trị' : 'Học vụ'}</td>
                  <td>{formatDate(user.createdAt)}</td>
                  <td>
                    <button
                      className="icon-danger"
                      type="button"
                      disabled={Boolean(busy) || user.username === currentUsername}
                      onClick={() => lockAction(handleDeleteUser)(user)}
                      aria-label={`Xóa ${user.username}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <StatusMessage type={userMessageType}>{userMessage}</StatusMessage>
        <p className="muted-note">
          <KeyRound size={13} /> Mỗi người một tài khoản để truy vết thao tác. Không thể xóa chính mình hoặc admin cuối cùng.
        </p>
      </div>

      {/* <div className="tool-panel">
        <div className="panel-title">
          <ScrollText size={20} />
          <h2>Nhật ký hoạt động</h2>
          <button className="ghost-button" type="button" onClick={() => lockAction(loadAudit)({ append: false })} disabled={Boolean(busy)}>
            <RefreshCw size={15} />
            Làm mới
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Thời gian</th>
                <th>Người thực hiện</th>
                <th>Hành động</th>
                <th>Đối tượng</th>
              </tr>
            </thead>
            <tbody>
              {audit.map((entry, index) => (
                <tr key={`${entry.ts}-${index}`}>
                  <td>{formatDate(entry.ts)}</td>
                  <td>{entry.actor || '—'}</td>
                  <td>{ACTION_LABELS[entry.action] || entry.action}</td>
                  <td>{entry.target || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {audit.length === 0 && <p className="muted-note">Chưa có hoạt động nào được ghi.</p>}

        {auditCursor && (
          <button
            className="ghost-button wide"
            type="button"
            disabled={Boolean(busy)}
            onClick={() => loadAudit({ cursor: auditCursor, append: true })}
          >
            Tải thêm
          </button>
        )}
      </div> */}
    </section>
  );
}
