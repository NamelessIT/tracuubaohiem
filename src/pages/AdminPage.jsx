import {
  AlertCircle,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Users,
  Eye,
  EyeOff
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import AppShell from '../components/AppShell.jsx';
import StatusMessage from '../components/StatusMessage.jsx';
import SystemAdminPanel from '../components/SystemAdminPanel.jsx';
import { fields } from '../constants/studentFields.js';
import { clearCsrfToken, csrfHeaders, requestJson, setCsrfToken } from '../lib/api.js';
import { useActionLock, useDebouncedCallback } from '../lib/hooks.js';
import { parseStudentFile } from '../lib/importer.js';

function makeEmptyForm() {
  return Object.fromEntries(fields.map((field) => [field.key, '']));
}

function formatDate(value) {
  if (!value) return 'Chưa có';

  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(new Date(value));
}

export default function AdminPage() {
  const [authenticated, setAuthenticated] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [currentUser, setCurrentUser] = useState('');
  const [currentRole, setCurrentRole] = useState('');
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [authMessage, setAuthMessage] = useState('');
  const [authMessageType, setAuthMessageType] = useState('info');

  const [categories, setCategories] = useState([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [stats, setStats] = useState({ total: 0, categories: 0, latestUpdate: '' });
  const [records, setRecords] = useState([]);
  const [importFileName, setImportFileName] = useState('');
  const [mode, setMode] = useState('replace');
  const [busy, setBusy] = useState('');
  const [categoryMessage, setCategoryMessage] = useState('');
  const [categoryMessageType, setCategoryMessageType] = useState('info');
  const [importMessage, setImportMessage] = useState('');
  const [importMessageType, setImportMessageType] = useState('info');
  const [studentMessage, setStudentMessage] = useState('');
  const [studentMessageType, setStudentMessageType] = useState('info');
  const [form, setForm] = useState(makeEmptyForm);
  const [editingMssv, setEditingMssv] = useState('');
  const [adminStudents, setAdminStudents] = useState([]);
  const [adminSearch, setAdminSearch] = useState('');
  const [nextCursor, setNextCursor] = useState(null);
  const listController = useRef(null);
  const listSequence = useRef(0);
  const lockAction = useActionLock();
  const [orgUsers, setOrgUsers] = useState([]);

  const [debouncedSearch, cancelDebouncedSearch] = useDebouncedCallback(
    (query) => loadStudentList({ categoryId: selectedCategoryId, query, cursor: '', append: false }),
    350
  );
  const [ownerSelect, setOwnerSelect] = useState('');
  const [ownerMessage, setOwnerMessage] = useState('');
  const [ownerMessageType, setOwnerMessageType] = useState('info');

  const selectedCategory = useMemo(
    () => categories.find((category) => category.id === selectedCategoryId),
    [categories, selectedCategoryId]
  );
  const previewRows = useMemo(() => records.slice(0, 6), [records]);
  const isBusy = Boolean(busy);

  useEffect(() => {
    bootstrapAuth();
    return () => {
      listController.current?.abort();
    };
    // Run once on mount; bootstrapAuth is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!authenticated || !selectedCategoryId) return;
    loadStudentList({ categoryId: selectedCategoryId, query: adminSearch, cursor: '', append: false });
    // Intentionally reload only when auth/category changes, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, selectedCategoryId]);

  // Admin only: keep the user list for the owner dropdown loaded.
  useEffect(() => {
    if (authenticated && currentRole === 'admin') loadOrgUsers();
  }, [authenticated, currentRole]);

  // Sync the owner dropdown to the currently selected category's owner.
  useEffect(() => {
    setOwnerSelect(selectedCategory?.ownerId || '');
    setOwnerMessage('');
  }, [selectedCategory]);

  async function bootstrapAuth() {
    try {
      const payload = await requestJson('/api/auth/me');
      setAdminConfigured(payload.adminConfigured !== false);
      if (payload.authenticated) {
        setCsrfToken(payload.csrfToken);
        setAuthenticated(true);
        setCurrentUser(payload.user || '');
        setCurrentRole(payload.role || '');
        await refreshOverview();
      }
    } catch (error) {
      setAuthMessage(error.message);
      setAuthMessageType('error');
    } finally {
      setAuthChecked(true);
    }
  }

  async function refreshOverview(preferredCategoryId = selectedCategoryId) {
    // Admin-scoped list: admin sees all categories, staff only their own. Totals
    // are computed from this scoped list so staff see only their own numbers.
    const categoryPayload = await requestJson('/api/admin/categories');
    const nextCategories = categoryPayload.categories || [];
    const nextSelected = preferredCategoryId && nextCategories.some((category) => category.id === preferredCategoryId)
      ? preferredCategoryId
      : nextCategories[0]?.id || '';

    const totalStudents = nextCategories.reduce((sum, category) => sum + (category.studentCount || 0), 0);
    const latestUpdate = nextCategories.reduce(
      (latest, category) => (category.updatedAt && category.updatedAt > latest ? category.updatedAt : latest),
      ''
    );

    setStats({ total: totalStudents, categories: nextCategories.length, latestUpdate });
    setCategories(nextCategories);
    setSelectedCategoryId(nextSelected);
  }

  // Loads the user list (admin only) to populate the owner-reassign dropdown.
  async function loadOrgUsers() {
    try {
      const payload = await requestJson('/api/admin/users');
      setOrgUsers(payload.users || []);
    } catch {
      setOrgUsers([]);
    }
  }

  async function handleReassignOwner() {
    if (!selectedCategoryId) return;
    setBusy('owner');
    setOwnerMessage('');
    try {
      await requestJson(`/api/admin/categories/${encodeURIComponent(selectedCategoryId)}/owner`, {
        method: 'PUT',
        headers: csrfHeaders(),
        body: JSON.stringify({ ownerId: ownerSelect })
      });
      const ownerName = orgUsers.find((user) => user.id === ownerSelect)?.username;
      setOwnerMessageType('success');
      setOwnerMessage(ownerSelect ? `Đã gán mục cho "${ownerName}".` : 'Đã bỏ chủ sở hữu (chỉ admin quản lý).');
      await refreshOverview(selectedCategoryId);
    } catch (error) {
      setOwnerMessageType('error');
      setOwnerMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function loadStudentList({
    categoryId = selectedCategoryId,
    query = adminSearch,
    cursor = '',
    append = false
  } = {}) {
    if (!categoryId) {
      listController.current?.abort();
      setAdminStudents([]);
      setNextCursor(null);
      return;
    }

    // Cancel any in-flight list load so rapid category switching / clicking
    // never lets a stale response overwrite the current category's list.
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    const sequence = listSequence.current + 1;
    listSequence.current = sequence;

    const params = new URLSearchParams({ admin: '1', limit: '25' });
    if (query.trim()) params.set('query', query.trim());
    if (cursor) params.set('cursor', cursor);

    try {
      const payload = await requestJson(
        `/api/categories/${encodeURIComponent(categoryId)}/students?${params.toString()}`,
        { signal: controller.signal }
      );
      if (sequence !== listSequence.current) return;
      setAdminStudents((current) => (append ? [...current, ...(payload.students || [])] : payload.students || []));
      setNextCursor(payload.nextCursor || null);
    } catch (error) {
      if (error.name === 'AbortError') return;
      throw error;
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    setBusy('login');
    setAuthMessage('');

    try {
      const payload = await requestJson('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(loginForm)
      });
      setCsrfToken(payload.csrfToken);
      setAuthenticated(true);
      setCurrentUser(payload.user || '');
      setCurrentRole(payload.role || '');
      setAuthMessageType('success');
      setAuthMessage('Đăng nhập thành công.');
      await refreshOverview();
    } catch (error) {
      setAuthMessageType('error');
      setAuthMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleLogout() {
    setBusy('logout');
    try {
      await requestJson('/api/auth/logout', {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify({})
      });
    } catch {
      // The local session is cleared even when the server cookie is already gone.
    } finally {
      clearCsrfToken();
      setAuthenticated(false);
      setCurrentUser('');
      setCurrentRole('');
      setCategories([]);
      setSelectedCategoryId('');
      setAuthMessage('');
      setBusy('');
    }
  }

  async function handleCreateCategory(event) {
    event.preventDefault();
    const name = newCategoryName.trim();

    if (!name) {
      setCategoryMessageType('error');
      setCategoryMessage('Vui lòng nhập tên mục.');
      return;
    }

    setBusy('category');
    setCategoryMessage('');

    try {
      const payload = await requestJson('/api/admin/categories', {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify({ name })
      });

      setCategoryMessageType('success');
      setCategoryMessage(`Đã tạo mục "${payload.category.name}".`);
      setNewCategoryName('');
      await refreshOverview(payload.category.id);
    } catch (error) {
      setCategoryMessageType('error');
      setCategoryMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleDeleteCategory(categoryId) {
    if (!confirm('Xóa mục này sẽ xóa tất cả sinh viên trong đó. Bạn chắc chứ?')) {
      return;
    }

    setBusy(`delete-category-${categoryId}`);
    setCategoryMessage('');

    try {
      await requestJson(`/api/admin/categories/${encodeURIComponent(categoryId)}`, {
        method: 'DELETE',
        headers: csrfHeaders()
      });
      setCategoryMessageType('success');
      setCategoryMessage('Đã xóa mục.');
      setRecords([]);
      setForm(makeEmptyForm());
      setEditingMssv('');
      await refreshOverview('');
    } catch (error) {
      setCategoryMessageType('error');
      setCategoryMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleToggleHidden(category) {
  setBusy(`toggle-hidden-${category.id}`);
  setCategoryMessage('');
  try {
    const payload = await requestJson(
      `/api/admin/categories/${encodeURIComponent(category.id)}/toggle-hidden`,
      { method: 'PATCH', headers: csrfHeaders() }
    );
    setCategoryMessageType('success');
    setCategoryMessage(
      payload.hidden
        ? `Đã ẩn mục "${payload.name}" — client không còn thấy.`
        : `Đã hiện mục "${payload.name}" — client thấy lại.`
    );
    await refreshOverview(selectedCategoryId);
  } catch (error) {
    setCategoryMessageType('error');
    setCategoryMessage(error.message);
  } finally {
    setBusy('');
  }
}

  async function handleFileChange(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    setBusy('parse-file');
    setImportMessage('');

    try {
      const parsed = await parseStudentFile(file);
      setRecords(parsed);
      setImportFileName(file.name);
      setImportMessageType('success');
      setImportMessage(`Đã đọc ${parsed.length.toLocaleString('vi-VN')} dòng từ ${file.name}.`);
    } catch (error) {
      setImportMessageType('error');
      setImportMessage(error.message || 'Không đọc được file. Vui lòng kiểm tra định dạng.');
      setRecords([]);
      setImportFileName('');
    } finally {
      setBusy('');
      event.target.value = '';
    }
  }

  async function handleImport() {
    if (!selectedCategoryId) {
      setImportMessageType('error');
      setImportMessage('Vui lòng chọn mục trước khi import.');
      return;
    }

    if (!records.length) {
      setImportMessageType('error');
      setImportMessage('Vui lòng chọn file có dữ liệu trước khi import.');
      return;
    }

    setBusy('import');
    setImportMessage('');

    try {
      const payload = await requestJson(`/api/admin/categories/${encodeURIComponent(selectedCategoryId)}/import`, {
        method: 'POST',
        headers: csrfHeaders(),
        body: JSON.stringify({
          records,
          mode,
          fileName: importFileName
        })
      });

      setImportMessageType('success');
      setImportMessage(
        `Đã import ${payload.imported.toLocaleString('vi-VN')} dòng vào mục "${selectedCategory?.name}".`
      );
      setRecords([]);
      setImportFileName('');
      await refreshOverview(selectedCategoryId);
      await loadStudentList({ categoryId: selectedCategoryId, query: adminSearch, cursor: '', append: false });
    } catch (error) {
      setImportMessageType('error');
      setImportMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleSaveStudent(event) {
    event.preventDefault();

    if (!selectedCategoryId) {
      setStudentMessageType('error');
      setStudentMessage('Vui lòng chọn mục.');
      return;
    }

    const mssvTrimmed = form.mssv.trim().toUpperCase();

    if (!mssvTrimmed) {
      setStudentMessageType('error');
      setStudentMessage('Vui lòng nhập MSSV.');
      return;
    }

    setBusy('student');
    setStudentMessage('');

    try {
      const pathMssv = editingMssv || mssvTrimmed;
      const payload = await requestJson(
        `/api/admin/categories/${encodeURIComponent(selectedCategoryId)}/students/${encodeURIComponent(pathMssv)}`,
        {
          method: 'PUT',
          headers: csrfHeaders(),
          body: JSON.stringify({
            ...form,
            mssv: mssvTrimmed
          })
        }
      );

      setStudentMessageType('success');
      setStudentMessage(`Đã lưu MSSV ${payload.student.mssv}.`);
      setForm(makeEmptyForm());
      setEditingMssv('');
      await refreshOverview(selectedCategoryId);
      await loadStudentList({ categoryId: selectedCategoryId, query: adminSearch, cursor: '', append: false });
    } catch (error) {
      setStudentMessageType('error');
      setStudentMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  async function handleDeleteStudent() {
    const mssv = (editingMssv || form.mssv).trim().toUpperCase();

    if (!selectedCategoryId || !mssv) {
      setStudentMessageType('error');
      setStudentMessage('Chọn mục và nhập MSSV cần xóa.');
      return;
    }

    if (!confirm(`Xóa MSSV ${mssv} khỏi mục "${selectedCategory?.name}"?`)) {
      return;
    }

    setBusy('student-delete');
    setStudentMessage('');

    try {
      const payload = await requestJson(
        `/api/admin/categories/${encodeURIComponent(selectedCategoryId)}/students/${encodeURIComponent(mssv)}`,
        {
          method: 'DELETE',
          headers: csrfHeaders()
        }
      );

      setStudentMessageType('success');
      setStudentMessage(`Đã xóa MSSV ${payload.deleted}.`);
      setForm(makeEmptyForm());
      setEditingMssv('');
      await refreshOverview(selectedCategoryId);
      await loadStudentList({ categoryId: selectedCategoryId, query: adminSearch, cursor: '', append: false });
    } catch (error) {
      setStudentMessageType('error');
      setStudentMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  function handleSelectStudent(student) {
    setEditingMssv(student.mssv);
    setForm({
      ...makeEmptyForm(),
      ...Object.fromEntries(fields.map((field) => [field.key, student[field.key] || '']))
    });
    setStudentMessageType('info');
    setStudentMessage(`Đang sửa MSSV ${student.mssv}.`);
  }

  function handleResetForm() {
    setForm(makeEmptyForm());
    setEditingMssv('');
    setStudentMessage('');
  }

  async function handleAdminSearch(event) {
    event.preventDefault();
    // Cancel any pending debounce so explicit submit doesn't double-fire.
    cancelDebouncedSearch();
    setBusy('student-list');
    try {
      await loadStudentList({ categoryId: selectedCategoryId, query: adminSearch, cursor: '', append: false });
    } catch (error) {
      setStudentMessageType('error');
      setStudentMessage(error.message);
    } finally {
      setBusy('');
    }
  }

  if (!authChecked) {
    return (
      <AppShell title="Quản lý dữ liệu" subtitle="Trang quản trị">
        <main className="admin-layout">
          <section className="tool-panel auth-panel">
            <Loader2 className="spin" size={22} />
            <p>Đang kiểm tra phiên đăng nhập...</p>
          </section>
        </main>
      </AppShell>
    );
  }

  if (!authenticated) {
    return (
      <AppShell title="Quản lý dữ liệu" subtitle="Trang quản trị">
        <main className="admin-layout auth-layout">
          <section className="tool-panel auth-panel">
            <div className="panel-title">
              <KeyRound size={20} />
              <h1>Đăng nhập quản trị</h1>
            </div>

            {!adminConfigured && (
              <StatusMessage type="error">
                Chưa cấu hình ADMIN_USERNAME, ADMIN_PASSWORD hoặc SESSION_SECRET.
              </StatusMessage>
            )}

            <form className="auth-form" onSubmit={lockAction(handleLogin)}>
              <label className="input-label">
                <span>Tài khoản</span>
                <input
                  value={loginForm.username}
                  onChange={(event) => setLoginForm((current) => ({ ...current, username: event.target.value }))}
                  autoComplete="username"
                />
              </label>

              <label className="input-label">
                <span>Mật khẩu</span>
                <input
                  value={loginForm.password}
                  onChange={(event) => setLoginForm((current) => ({ ...current, password: event.target.value }))}
                  type="password"
                  autoComplete="current-password"
                />
              </label>

              <button className="primary-button wide" type="submit" disabled={isBusy || !adminConfigured}>
                {busy === 'login' ? <Loader2 className="spin" size={18} /> : <KeyRound size={18} />}
                Đăng nhập
              </button>
            </form>

            <StatusMessage type={authMessageType}>{authMessage}</StatusMessage>
            <p className="muted-note">Dev mặc định: admin / admin123. Production phải đổi trong file .env.</p>
          </section>
        </main>
      </AppShell>
    );
  }

  return (
    <AppShell title="Quản lý dữ liệu" subtitle="Trang quản trị">
      <main className="admin-layout">
        <section className="admin-header">
          <div>
            <p className="eyebrow">
              Bộ phận học vụ
              {currentUser ? ` · ${currentUser}` : ''}
              {currentRole ? ` (${currentRole === 'admin' ? 'Quản trị' : 'Học vụ'})` : ''}
            </p>
            <h1>Quản lý dữ liệu tra cứu</h1>
          </div>

          <div className="header-actions">
            <button className="ghost-button" type="button" onClick={() => lockAction(refreshOverview)(selectedCategoryId)} disabled={isBusy}>
              <RefreshCw size={17} />
              Làm mới
            </button>
            <button className="danger-button" type="button" onClick={lockAction(handleLogout)} disabled={isBusy}>
              <LogOut size={17} />
              Đăng xuất
            </button>
          </div>
        </section>

        <section className="data-summary">
          <div>
            <span>Tổng mục</span>
            <strong>{categories.length.toLocaleString('vi-VN')}</strong>
          </div>
          <div>
            <span>Tổng sinh viên</span>
            <strong>{stats.total.toLocaleString('vi-VN')}</strong>
          </div>
          <div>
            <span>Lần cập nhật gần nhất</span>
            <strong>{formatDate(stats.latestUpdate)}</strong>
          </div>
          <div>
            <span>File chờ import</span>
            <strong>{records.length.toLocaleString('vi-VN')} dòng</strong>
          </div>
        </section>

        {currentRole === 'admin' && <SystemAdminPanel currentUsername={currentUser} />}

        <section className="admin-grid">
          <div className="tool-panel">
            <div className="panel-title">
              <Database size={20} />
              <h2>Quản lý mục</h2>
            </div>

            <form onSubmit={lockAction(handleCreateCategory)}>
              <label className="input-label">
                <span>Tạo mục mới</span>
                <div className="inline-control">
                  <input
                    value={newCategoryName}
                    onChange={(event) => {
                      setNewCategoryName(event.target.value);
                      setCategoryMessage('');
                    }}
                    placeholder="VD: CNTT, Kế toán..."
                  />
                  <button className="primary-button" type="submit" disabled={isBusy}>
                    {busy === 'category' ? <Loader2 className="spin" size={18} /> : <Plus size={18} />}
                    Tạo
                  </button>
                </div>
              </label>
            </form>

            <div className="category-list" aria-label="Mục hiện có">
              {categories.map((category) => (
                <div
                  key={category.id}
                  className={`category-list-item ${selectedCategoryId === category.id ? 'selected' : ''} ${category.hidden ? 'is-hidden' : ''}`}
                >
                  <button
                    type="button"
                    className="category-list-main"
                    onClick={() => {
                      setSelectedCategoryId(category.id);
                      setAdminSearch('');
                      setRecords([]);
                      setForm(makeEmptyForm());
                      setEditingMssv('');
                    }}
                  >
                    <strong>
                      {category.name}
                      {category.hidden && <span className="hidden-badge">Đã ẩn</span>}
                    </strong>
                    <small>
                      {(category.studentCount || 0).toLocaleString('vi-VN')} sinh viên
                      {currentRole === 'admin' ? ` · ${category.ownerName || 'không có chủ'}` : ''}
                    </small>
                  </button>
                  <button
                    className="icon-ghost"
                    type="button"
                    onClick={() => lockAction(handleToggleHidden)(category)}
                    disabled={isBusy}
                    aria-label={category.hidden ? `Hiện mục ${category.name}` : `Ẩn mục ${category.name}`}
                    title={category.hidden ? 'Đang ẩn với client — bấm để hiện' : 'Đang hiện với client — bấm để ẩn'}
                  >
                    {busy === `toggle-hidden-${category.id}` ? (
                      <Loader2 className="spin" size={16} />
                    ) : category.hidden ? (
                      <EyeOff size={16} />
                    ) : (
                      <Eye size={16} />
                    )}
                  </button>
                  <button
                    className="icon-danger"
                    type="button"
                    onClick={() => lockAction(handleDeleteCategory)(category.id)}
                    aria-label={`Xóa mục ${category.name}`}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>

            {categories.length === 0 && (
              <div className="empty-state compact">
                <AlertCircle size={22} />
                <p>Chưa có mục nào. Tạo mục trước khi import hoặc thêm sinh viên.</p>
              </div>
            )}

            {selectedCategory && (
              <p className="selected-line">
                Mục đang chọn: <strong>{selectedCategory.name}</strong>
              </p>
            )}

            {currentRole === 'admin' && selectedCategory && (
              <div className="owner-reassign">
                <label className="input-label">
                  <span>Chủ sở hữu mục</span>
                  <div className="inline-control">
                    <select value={ownerSelect} onChange={(event) => setOwnerSelect(event.target.value)}>
                      <option value="">— Không có chủ (chỉ admin) —</option>
                      {orgUsers.map((user) => (
                        <option key={user.id} value={user.id}>
                          {user.username} ({user.role === 'admin' ? 'Quản trị' : 'Học vụ'})
                        </option>
                      ))}
                    </select>
                    <button
                      className="primary-button"
                      type="button"
                      onClick={lockAction(handleReassignOwner)}
                      disabled={isBusy || ownerSelect === (selectedCategory.ownerId || '')}
                    >
                      {busy === 'owner' ? <Loader2 className="spin" size={18} /> : <CheckCircle2 size={18} />}
                      Gán
                    </button>
                  </div>
                </label>
                <StatusMessage type={ownerMessageType}>{ownerMessage}</StatusMessage>
              </div>
            )}

            <StatusMessage type={categoryMessageType}>{categoryMessage}</StatusMessage>
          </div>

          <div className="tool-panel">
            <div className="panel-title">
              <FileSpreadsheet size={20} />
              <h2>Import Excel/CSV</h2>
            </div>

            {!selectedCategoryId ? (
              <div className="warning-box">
                <AlertCircle size={24} />
                <p>Vui lòng tạo hoặc chọn mục trước khi import dữ liệu.</p>
              </div>
            ) : (
              <>
                <label className="file-drop">
                  <Upload size={28} />
                  <span>Chọn file `.xlsx` hoặc `.csv`</span>
                  <input accept=".xlsx,.csv" type="file" onChange={handleFileChange} />
                </label>

                <div className="segmented" role="group" aria-label="Chế độ import">
                  <button
                    className={mode === 'replace' ? 'selected' : ''}
                    type="button"
                    onClick={() => setMode('replace')}
                    disabled={isBusy}
                  >
                    Ghi đè mục này
                  </button>
                  <button
                    className={mode === 'append' ? 'selected' : ''}
                    type="button"
                    onClick={() => setMode('append')}
                    disabled={isBusy}
                  >
                    Thêm vào mục này
                  </button>
                </div>

                <button
                  className="primary-button wide"
                  type="button"
                  onClick={lockAction(handleImport)}
                  disabled={isBusy || !records.length}
                >
                  {busy === 'import' ? <Loader2 className="spin" size={18} /> : <Upload size={18} />}
                  Import dữ liệu
                </button>

                <StatusMessage type={importMessageType}>{importMessage}</StatusMessage>
              </>
            )}
          </div>

          <div className="tool-panel">
            <div className="panel-title">
              <Plus size={20} />
              <h2>{editingMssv ? `Sửa MSSV ${editingMssv}` : 'Thêm hoặc sửa nhanh'}</h2>
            </div>

            {!selectedCategoryId ? (
              <div className="warning-box">
                <AlertCircle size={24} />
                <p>Vui lòng tạo hoặc chọn mục trước khi thêm sinh viên.</p>
              </div>
            ) : (
              <form className="student-form" onSubmit={lockAction(handleSaveStudent)}>
                {fields.map((field) => (
                  <label className="input-label" key={field.key}>
                    <span>
                      {field.label}
                      {field.required ? ' *' : ''}
                    </span>
                    <input
                      type={field.type || 'text'}
                      pattern={field.pattern}
                      title={field.title}
                      value={form[field.key] ?? ''}
                      onChange={(event) => {
                        setForm((current) => ({
                          ...current,
                          [field.key]: event.target.value
                        }));
                        setStudentMessage('');
                      }}
                    />
                  </label>
                ))}

                <div className="form-actions">
                  <button className="primary-button" type="submit" disabled={isBusy}>
                    {busy === 'student' ? <Loader2 className="spin" size={18} /> : <CheckCircle2 size={18} />}
                    Lưu
                  </button>
                  <button className="ghost-button" type="button" onClick={handleResetForm} disabled={isBusy}>
                    Làm trống
                  </button>
                  <button className="danger-button" type="button" onClick={lockAction(handleDeleteStudent)} disabled={isBusy}>
                    <Trash2 size={18} />
                    Xóa MSSV
                  </button>
                </div>
              </form>
            )}
            <StatusMessage type={studentMessageType}>{studentMessage}</StatusMessage>
          </div>
        </section>
      


        <section className="preview-table" aria-label="Danh sách sinh viên trong mục">
          <div className="panel-title">
            <Users size={20} />
            <h2>Danh sách trong mục</h2>
          </div>

          <form className="inline-control list-search" onSubmit={lockAction(handleAdminSearch)}>
            <input
              value={adminSearch}
              onChange={(event) => {
                const query = event.target.value;
                setAdminSearch(query);
                debouncedSearch(query);
              }}
              placeholder="Tìm MSSV, họ tên, lớp..."
            />
          </form>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>MSSV</th>
                  <th>Họ tên</th>
                  <th>Lớp</th>
                  <th>Ngành</th>
                  <th>Khoa</th>
                  <th>Email</th>
                  <th>Số điện thoại</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {adminStudents.map((student) => (
                  <tr key={student.mssv} onClick={() => handleSelectStudent(student)} className="clickable-row">
                    <td>{student.mssv || ''}</td>
                    <td>{student.hoTen || ''}</td>
                    <td>{student.lop || ''}</td>
                    <td>{student.nganh || ''}</td>
                    <td>{student.khoa || ''}</td>
                    <td>{student.email || ''}</td>
                    <td>{student.sdt || ''}</td>
                    <td>{student.trangThai || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {adminStudents.length === 0 && (
            <div className="empty-state compact">
              <AlertCircle size={22} />
              <p>Chưa có sinh viên phù hợp trong mục này.</p>
            </div>
          )}

          {nextCursor && (
            <button
              className="ghost-button wide"
              type="button"
              disabled={isBusy}
              onClick={() => loadStudentList({ categoryId: selectedCategoryId, query: adminSearch, cursor: nextCursor, append: true })}
            >
              Tải thêm
            </button>
          )}
        </section>

        {previewRows.length > 0 && (
          <section className="preview-table" aria-label="Xem trước dữ liệu import">
            <div className="panel-title">
              <Database size={20} />
              <h2>Xem trước dữ liệu import</h2>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>MSSV</th>
                    <th>Họ tên</th>
                    <th>Lớp</th>
                    <th>Ngành</th>
                    <th>Email</th>
                    <th>Số điện thoại</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((record, index) => (
                    <tr key={`${record.mssv}-${index}`}>
                      <td>{record.mssv || '-'}</td>
                      <td>{record.hoTen || '-'}</td>
                      <td>{record.lop || '-'}</td>
                      <td>{record.nganh || '-'}</td>
                      <td>{record.trangThai || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>
    </AppShell>
  );
}
