import { AlertCircle, ArrowLeft, Database, Loader2, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import AppShell from '../components/AppShell.jsx';
import StatusMessage from '../components/StatusMessage.jsx';
import StudentDetails from '../components/StudentDetails.jsx';
import { requestJson } from '../lib/api.js';
import { getCachedSearch, setCachedSearch } from '../lib/searchCache.js';

export default function ClientPage() {
  const [categories, setCategories] = useState([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState(null);
  const [query, setQuery] = useState('');
  const [student, setStudent] = useState(null);
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [stats, setStats] = useState({ total: 0, latestUpdate: '' });
  const searchController = useRef(null);
  const searchSequence = useRef(0);
  const lastSubmit = useRef({ query: '', at: 0 });

  const selectedCategory = useMemo(
    () => categories.find((category) => category.id === selectedCategoryId),
    [categories, selectedCategoryId]
  );

  useEffect(() => {
    loadInitialData();

    return () => {
      searchController.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectedCategoryId) return;
    const normalized = query.trim();

    if (!normalized) {
      searchController.current?.abort();
      setStudent(null);
      setMatches([]);
      setMessage('');
      setLoading(false);
      return;
    }

    if (normalized.length < 2) {
      searchController.current?.abort();
      setStudent(null);
      setMatches([]);
      setMessage('Nhập đúng MSSV để tra cứu.');
      setLoading(false);
      return;
    }

    const timer = setTimeout(() => {
      searchStudents(normalized, { showEmptyMessage: false });
    }, 450);

    return () => clearTimeout(timer);
    // Debounced search reacts only to query/category; searchStudents is stable enough here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, selectedCategoryId]);

  async function loadInitialData() {
    try {
      const [categoryPayload, statsPayload] = await Promise.all([
        requestJson('/api/categories'),
        requestJson('/api/stats')
      ]);
      setCategories(categoryPayload.categories || []);
      setStats(statsPayload);
    } catch (error) {
      setMessage(error.message || 'Không tải được dữ liệu tra cứu.');
    }
  }

  function handleSelectCategory(categoryId) {
    searchController.current?.abort();
    setSelectedCategoryId(categoryId);
    setQuery('');
    setStudent(null);
    setMatches([]);
    setMessage('');
    setLoading(false);
  }

  function handleBackToCategories() {
    searchController.current?.abort();
    setSelectedCategoryId(null);
    setQuery('');
    setStudent(null);
    setMatches([]);
    setMessage('');
    setLoading(false);
  }

  function applyResults(results) {
    if (results.length === 1) {
      setStudent(results[0]);
      setMatches([]);
      setMessage('');
    } else if (results.length > 1) {
      setStudent(null);
      setMatches(results);
      setMessage('Chọn sinh viên từ danh sách bên dưới:');
    } else {
      setStudent(null);
      setMatches([]);
      setMessage('Không tìm thấy MSSV này trong mục. Vui lòng nhập đúng và đầy đủ MSSV.');
    }
  }

  async function searchStudents(keyword, { showEmptyMessage = true } = {}) {
    if (!selectedCategoryId) return;

    const normalized = keyword.trim();

    if (!normalized || normalized.length < 2) {
      if (showEmptyMessage) {
        setMessage('Vui lòng nhập đúng MSSV để tra cứu.');
      }
      setStudent(null);
      setMatches([]);
      return;
    }

    // Per-tab cache: repeated / back-and-forth queries are served instantly with
    // no network call. The server stays the source of truth on a cache miss.
    const cached = getCachedSearch(selectedCategoryId, normalized);
    if (cached) {
      searchController.current?.abort();
      searchSequence.current += 1; // supersede any in-flight request
      setLoading(false);
      applyResults(cached);
      return;
    }

    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = controller;
    const sequence = searchSequence.current + 1;
    searchSequence.current = sequence;

    setLoading(true);
    setMessage('');
    setStudent(null);
    setMatches([]);

    try {
      const params = new URLSearchParams({ query: normalized, limit: '20' });
      const payload = await requestJson(
        `/api/categories/${encodeURIComponent(selectedCategoryId)}/students?${params.toString()}`,
        { signal: controller.signal }
      );

      if (sequence !== searchSequence.current) return;

      const results = payload.students || [];
      setCachedSearch(selectedCategoryId, normalized, results);
      applyResults(results);
    } catch (error) {
      if (error.name !== 'AbortError') {
        setMessage(error.message);
      }
    } finally {
      if (sequence === searchSequence.current) {
        setLoading(false);
      }
    }
  }

  async function handleSearch(event) {
    event.preventDefault();

    // Throttle duplicate submits (button mashing / Enter spam): ignore the same
    // query fired again within the debounce window. Distinct queries still pass.
    const submitted = query.trim();
    const now = Date.now();
    if (submitted === lastSubmit.current.query && now - lastSubmit.current.at < 450) {
      return;
    }
    lastSubmit.current = { query: submitted, at: now };

    await searchStudents(query);
  }

  if (selectedCategoryId === null) {
    return (
      <AppShell title="Tra cứu sinh viên" subtitle="Phòng học vụ">
        <main className="client-layout">
          <section className="search-section">
            <div className="section-copy">
              <p className="eyebrow">Tra cứu thông tin</p>
              <h1>Chọn mục để bắt đầu</h1>
            </div>

            <div className="stats-line">
              <span>{categories.length.toLocaleString('vi-VN')} mục</span>
              <span>{stats.total.toLocaleString('vi-VN')} sinh viên</span>
            </div>
          </section>

          {categories.length === 0 ? (
            <section className="empty-state">
              <AlertCircle size={44} />
              <p>Chưa có mục nào được tạo. Vui lòng liên hệ bộ phận học vụ.</p>
            </section>
          ) : (
            <section className="categories-grid" aria-label="Danh sách mục tra cứu">
              {categories.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className="category-card"
                  onClick={() => handleSelectCategory(category.id)}
                >
                  <span className="category-card-icon">
                    <Database size={28} />
                  </span>
                  <span>
                    <strong>{category.name}</strong>
                    <small>{(category.studentCount || 0).toLocaleString('vi-VN')} sinh viên</small>
                  </span>
                </button>
              ))}
            </section>
          )}
        </main>
      </AppShell>
    );
  }

  return (
    <AppShell title="Tra cứu sinh viên" subtitle="Phòng học vụ">
      <main className="client-layout">
        <section className="search-section">
          <div className="section-copy">
            <button className="ghost-button back-button" type="button" onClick={handleBackToCategories}>
              <ArrowLeft size={17} />
              Quay lại
            </button>

            <p className="eyebrow">Mục: {selectedCategory?.name}</p>
            <h1>Nhập đúng MSSV để tra cứu</h1>
          </div>

          <form className="search-form" onSubmit={handleSearch}>
            <label htmlFor="search-student">Mã số sinh viên (MSSV)</label>

            <div className="search-row">
              <input
                id="search-student"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nhập đúng và đầy đủ MSSV, VD: 22001"
                autoComplete="off"
              />

              <button className="primary-button" type="submit" disabled={loading || query.trim().length < 2}>
                {loading ? <Loader2 className="spin" size={18} /> : <Search size={18} />}
                Tìm
              </button>
            </div>
          </form>

          <StatusMessage>{message}</StatusMessage>
        </section>

        {matches.length > 0 && (
          <section className="result-list" aria-label="Kết quả tìm kiếm">
            {matches.map((item) => (
              <button
                className="student-row"
                key={item.mssv}
                type="button"
                onClick={() => {
                  setStudent(item);
                  setMatches([]);
                  setMessage('');
                }}
              >
                <span>
                  <strong>{item.hoTen || 'Chưa có họ tên'}</strong>
                  <small>{item.lop || item.nganh || 'Chưa cập nhật lớp/ngành'}</small>
                </span>
                <b>{item.mssv}</b>
              </button>
            ))}
          </section>
        )}

        <StudentDetails student={student} />
      </main>
    </AppShell>
  );
}
