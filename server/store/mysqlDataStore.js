import mysql from 'mysql2/promise';

import { config, ROLES, DEFAULT_ROLE } from '../config.js';
import { clampText, makeId, normalizeForSearch } from '../lib/text.js';
import { normalizeStudent, publicStudent, studentSearchText } from '../lib/students.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { searchCache } from '../cache/searchCache.js';
import { DataStore } from './DataStore.js';

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function publicUser(user) {
  const { passwordHash, ...rest } = user;
  return rest;
}

// 9 cột chuẩn — mọi field khác gom vào `extra` JSON
const STANDARD_FIELDS = [
  'mssv', 'hoTen', 'lop', 'nganh', 'khoa',
  'email', 'sdt', 'trangThai', 'ghiChu'
];

// Map row từ DB → object giống JsonDataStore format
function rowToStudent(row) {
  const student = {
    mssv: row.mssv,
    hoTen: row.ho_ten,
    lop: row.lop,
    nganh: row.nganh,
    khoa: row.khoa,
    email: row.email,
    sdt: row.sdt,
    trangThai: row.trang_thai,
    ghiChu: row.ghi_chu,
    categoryId: row.category_id,
    updatedAt: row.updated_at,
  };
  if (row.extra) {
    const extra = typeof row.extra === 'string' ? JSON.parse(row.extra) : row.extra;
    Object.assign(student, extra);
  }
  return student;
}

function rowToCategory(row) {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id || '',
    ownerName: row.owner_name || '',
    createdAt: row.created_at,
    hidden: Boolean(row.hidden),
  };
}

function rowToUser(row) {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
  };
}

export class MysqlDataStore extends DataStore {
  constructor() {
    super();
    this.pool = null;
    this.generation = 0;
  }

  // ─── lifecycle ───

  async init() {
    this.pool = mysql.createPool({
      host: config.mysql.host,
      port: config.mysql.port,
      user: config.mysql.user,
      password: config.mysql.password,
      database: config.mysql.database,
      connectionLimit: config.mysql.connectionLimit,
      charset: config.mysql.charset,
    });

    // Kiểm tra kết nối
    const conn = await this.pool.getConnection();
    conn.release();

    await this._ensureSchema();
    await this.seedAdminIfEmpty();
  }

  // Tạo bảng nếu chưa có (idempotent). Cho phép người clone repo chỉ cần tạo
  // database trống rồi `npm run dev` là chạy ngay, không cần chạy DDL tay.
  // Lưu ý: database `tracuu` vẫn phải tạo thủ công vì pool kết nối thẳng vào nó.
  async _ensureSchema() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS categories (
        id VARCHAR(36) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        owner_id VARCHAR(36) DEFAULT NULL,
        owner_name VARCHAR(255) DEFAULT NULL,
        hidden TINYINT(1) NOT NULL DEFAULT 0,
        created_at VARCHAR(30) NOT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS students (
        category_id VARCHAR(36) NOT NULL,
        mssv VARCHAR(50) NOT NULL,
        ho_ten VARCHAR(255) NOT NULL DEFAULT '',
        lop VARCHAR(100) NOT NULL DEFAULT '',
        nganh VARCHAR(255) NOT NULL DEFAULT '',
        khoa VARCHAR(255) NOT NULL DEFAULT '',
        email VARCHAR(200) NOT NULL DEFAULT '',
        sdt VARCHAR(50) NOT NULL DEFAULT '',
        trang_thai VARCHAR(120) NOT NULL DEFAULT '',
        ghi_chu VARCHAR(500) NOT NULL DEFAULT '',
        search_text TEXT NOT NULL,
        extra JSON DEFAULT NULL,
        updated_at VARCHAR(30) NOT NULL,
        PRIMARY KEY (category_id, mssv),
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(36) PRIMARY KEY,
        username VARCHAR(100) NOT NULL UNIQUE,
        password_hash VARCHAR(200) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'staff',
        created_at VARCHAR(30) NOT NULL
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ts VARCHAR(30) NOT NULL,
        actor VARCHAR(100) DEFAULT NULL,
        action VARCHAR(100) NOT NULL,
        target VARCHAR(255) DEFAULT NULL,
        detail JSON DEFAULT NULL,
        INDEX idx_ts (ts)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
  }

  getGeneration() {
    return this.generation;
  }

  // Gọi sau mỗi mutation để invalidate cache
  _bump() {
    this.generation += 1;
    searchCache.clear();
  }

  // ─── categories (read) ───

  async stats() {
    const [[{ total }]] = await this.pool.query(
      'SELECT COUNT(*) AS total FROM students'
    );
    const [[{ catCount }]] = await this.pool.query(
      'SELECT COUNT(*) AS catCount FROM categories'
    );
    const [[{ latestUpdate }]] = await this.pool.query(
      'SELECT MAX(updated_at) AS latestUpdate FROM students'
    );
    return { total, categories: catCount, latestUpdate: latestUpdate || '' };
  }

  // Public: không lộ owner info
    async categories() {
    const [rows] = await this.pool.query(`
        SELECT c.id, c.name, c.created_at,
            COUNT(s.mssv) AS studentCount,
            COALESCE(MAX(s.updated_at), c.created_at) AS updatedAt
        FROM categories c
        LEFT JOIN students s ON s.category_id = c.id
        WHERE c.hidden = 0
        GROUP BY c.id
        ORDER BY c.created_at
    `);
    return rows.map(r => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      studentCount: Number(r.studentCount),
      updatedAt: r.updatedAt,
    }));
  }

  // Admin: chỉ category mà session được quản lý
async manageableCategories(session) {
  let rows;
  if (session.role === 'admin') {
    [rows] = await this.pool.query(`
      SELECT c.id, c.name, c.owner_id, c.owner_name, c.created_at, c.hidden,
             COUNT(s.mssv) AS studentCount,
             COALESCE(MAX(s.updated_at), c.created_at) AS updatedAt
      FROM categories c
      LEFT JOIN students s ON s.category_id = c.id
      GROUP BY c.id
      ORDER BY c.created_at
    `);
  } else {
    [rows] = await this.pool.query(`
      SELECT c.id, c.name, c.owner_id, c.owner_name, c.created_at, c.hidden,
             COUNT(s.mssv) AS studentCount,
             COALESCE(MAX(s.updated_at), c.created_at) AS updatedAt
      FROM categories c
      LEFT JOIN students s ON s.category_id = c.id
      WHERE c.owner_id = ?
      GROUP BY c.id
      ORDER BY c.created_at
    `, [session.sub]);
  }
  return rows.map(r => ({
    id: r.id,
    name: r.name,
    ownerId: r.owner_id || '',
    ownerName: r.owner_name || '',
    createdAt: r.created_at,
    hidden: Boolean(r.hidden),   // ← giờ mới có dữ liệu thật
    studentCount: Number(r.studentCount),
    updatedAt: r.updatedAt,
  }));
}

    async toggleCategoryHidden(categoryId) {
    const category = await this._ensureCategory(categoryId);
    const newHidden = category.hidden ? 0 : 1;
    await this.pool.query(
        'UPDATE categories SET hidden = ? WHERE id = ?',
        [newHidden, categoryId]
    );
    this._bump();
    return { id: categoryId, name: category.name, hidden: Boolean(newHidden) };
    }

  async findCategory(categoryId) {
    const [rows] = await this.pool.query(
      'SELECT * FROM categories WHERE id = ?', [categoryId]
    );
    return rows.length ? rowToCategory(rows[0]) : undefined;
  }

  // Thuần JS — không query DB
  canManage(category, session) {
    if (!session) return false;
    if (session.role === 'admin') return true;
    return Boolean(category.ownerId) && category.ownerId === session.sub;
  }

  // ─── students (read) ───

  async searchStudents(categoryId, { query = '', limit = 20, cursor = 0 } = {}) {
    await this._ensureCategory(categoryId);
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const safeCursor = Math.max(Number(cursor) || 0, 0);

    const normalizedQuery = normalizeForSearch(query);
    let countSql, dataSql, params;

    if (normalizedQuery) {
      const pattern = `%${normalizedQuery}%`;
      countSql = 'SELECT COUNT(*) AS total FROM students WHERE category_id = ? AND search_text LIKE ?';
      dataSql = 'SELECT * FROM students WHERE category_id = ? AND search_text LIKE ? ORDER BY mssv LIMIT ? OFFSET ?';
      params = [categoryId, pattern];
    } else {
      countSql = 'SELECT COUNT(*) AS total FROM students WHERE category_id = ?';
      dataSql = 'SELECT * FROM students WHERE category_id = ? ORDER BY mssv LIMIT ? OFFSET ?';
      params = [categoryId];
    }

    const [[{ total }]] = await this.pool.query(countSql, params);
    const [rows] = await this.pool.query(dataSql, [...params, safeLimit, safeCursor]);

    const students = rows.map(r => publicStudent(rowToStudent(r)));
    const nextCursor = safeCursor + safeLimit < total ? String(safeCursor + safeLimit) : null;
    return { students, total, nextCursor };
  }

  async lookupByMssv(categoryId, mssv) {
    await this._ensureCategory(categoryId, { allowHidden: false });
    const clean = clampText(mssv, 40).toUpperCase();
    if (!clean) return { students: [], total: 0, nextCursor: null };

    const [rows] = await this.pool.query(
      'SELECT * FROM students WHERE category_id = ? AND mssv = ?',
      [categoryId, clean]
    );
    const students = rows.map(r => publicStudent(rowToStudent(r)));
    return { students, total: students.length, nextCursor: null };
  }

  // ─── categories (write) ───

  async addCategory(name, owner = {}) {
    const cleanName = clampText(name, 120);
    if (!cleanName) throw httpError('Vui lòng nhập tên mục.', 400);

    // Check trùng tên (normalize cả 2 bên)
    const [existing] = await this.pool.query('SELECT id, name FROM categories');
    const dup = existing.find(r => normalizeForSearch(r.name) === normalizeForSearch(cleanName));
    if (dup) throw httpError('Mục này đã tồn tại.', 409);

    const now = new Date().toISOString();
    const id = makeId('cat');
    await this.pool.query(
      'INSERT INTO categories (id, name, owner_id, owner_name, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?)',
      [id, cleanName, clampText(owner.id, 80), clampText(owner.name, 120), now, false]
    );
    this._bump();
    return { id, name: cleanName, ownerId: clampText(owner.id, 80), ownerName: clampText(owner.name, 120), createdAt: now, hidden: false };
  }

  async deleteCategory(categoryId) {
    await this._ensureCategory(categoryId);
    // ON DELETE CASCADE sẽ xóa students tự động
    await this.pool.query('DELETE FROM categories WHERE id = ?', [categoryId]);
    this._bump();
  }

  async setCategoryOwner(categoryId, owner = {}) {
    const category = await this._ensureCategory(categoryId);
    const ownerId = clampText(owner.id, 80);
    const ownerName = clampText(owner.name, 120);
    await this.pool.query(
      'UPDATE categories SET owner_id = ?, owner_name = ? WHERE id = ?',
      [ownerId, ownerName, categoryId]
    );
    this._bump();
    return { id: categoryId, name: category.name, ownerId, ownerName, hidden: category.hidden, createdAt: category.createdAt };
  }

  // ─── students (write) ───

  async importStudents(categoryId, records, mode) {
    await this._ensureCategory(categoryId);

    if (!Array.isArray(records)) throw httpError('Dữ liệu import không hợp lệ.', 400);
    if (records.length > config.maxImportRecords) {
      throw httpError(`File vượt quá giới hạn ${config.maxImportRecords.toLocaleString('vi-VN')} dòng.`, 413);
    }

    const incoming = records.map(normalizeStudent).filter(s => s.mssv);
    if (!incoming.length) throw httpError('File chưa có dòng hợp lệ hoặc thiếu cột MSSV.', 400);

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      if (mode === 'replace') {
        await conn.query('DELETE FROM students WHERE category_id = ?', [categoryId]);
      }

      for (const student of incoming) {
        const extra = this._extractExtra(student);
        const searchText = studentSearchText(student);
        // INSERT ... ON DUPLICATE KEY UPDATE = upsert
        await conn.query(`
          INSERT INTO students
            (category_id, mssv, ho_ten, lop, nganh, khoa, email, sdt, trang_thai, ghi_chu, search_text, extra, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
            ho_ten=VALUES(ho_ten), lop=VALUES(lop), nganh=VALUES(nganh),
            khoa=VALUES(khoa), email=VALUES(email), sdt=VALUES(sdt),
            trang_thai=VALUES(trang_thai), ghi_chu=VALUES(ghi_chu),
            search_text=VALUES(search_text), extra=VALUES(extra), updated_at=VALUES(updated_at)
        `, [
            categoryId, student.mssv,
            student.hoTen || '', student.lop || '', student.nganh || '',
            student.khoa || '', student.email || '', student.sdt || '',
            student.trangThai || '', student.ghiChu || '',
            searchText,
            extra ? JSON.stringify(extra) : null,
            student.updatedAt
            ]);
      }

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    this._bump();
    const [[{ total }]] = await this.pool.query(
      'SELECT COUNT(*) AS total FROM students'
    );
    return { imported: incoming.length, total };
  }

  async upsertStudent(categoryId, pathMssv, record) {
    await this._ensureCategory(categoryId);
    const student = normalizeStudent(record);
    const oldMssv = clampText(pathMssv, 40).toUpperCase();
    if (!student.mssv) throw httpError('Vui lòng nhập MSSV.', 400);

    // Nếu đổi MSSV, check MSSV mới đã tồn tại chưa
    if (oldMssv && oldMssv !== student.mssv) {
      const [existing] = await this.pool.query(
        'SELECT mssv FROM students WHERE category_id = ? AND mssv = ?',
        [categoryId, student.mssv]
      );
      if (existing.length) throw httpError('MSSV mới đã tồn tại trong mục này.', 409);

      // Xóa record cũ
      await this.pool.query(
        'DELETE FROM students WHERE category_id = ? AND mssv = ?',
        [categoryId, oldMssv]
      );
    }

    const extra = this._extractExtra(student);
    const searchText = studentSearchText(student);

    await this.pool.query(`
      INSERT INTO students
        (category_id, mssv, ho_ten, lop, nganh, khoa, email, sdt, trang_thai, ghi_chu, search_text, extra, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        ho_ten=VALUES(ho_ten), lop=VALUES(lop), nganh=VALUES(nganh),
        khoa=VALUES(khoa), email=VALUES(email), sdt=VALUES(sdt),
        trang_thai=VALUES(trang_thai), ghi_chu=VALUES(ghi_chu),
        search_text=VALUES(search_text), extra=VALUES(extra), updated_at=VALUES(updated_at)
    `, [
      categoryId, student.mssv,
      student.hoTen || '', student.lop || '', student.nganh || '',
      student.khoa || '', student.email || '', student.sdt || '',
      student.trangThai || '', student.ghiChu || '',
      searchText,
      extra ? JSON.stringify(extra) : null,
      student.updatedAt
    ]);

    this._bump();
    const [[{ total }]] = await this.pool.query('SELECT COUNT(*) AS total FROM students');
    return { student: publicStudent(student), total };
  }

  async deleteStudent(categoryId, mssv) {
    await this._ensureCategory(categoryId);
    const cleanMssv = clampText(mssv, 40).toUpperCase();

    const [result] = await this.pool.query(
      'DELETE FROM students WHERE category_id = ? AND mssv = ?',
      [categoryId, cleanMssv]
    );
    if (result.affectedRows === 0) {
      throw httpError('Không tìm thấy sinh viên để xóa trong mục này.', 404);
    }

    this._bump();
    const [[{ total }]] = await this.pool.query('SELECT COUNT(*) AS total FROM students');
    return { deleted: cleanMssv, total };
  }

  // ─── users ───

  async hasUsers() {
    const [[{ cnt }]] = await this.pool.query('SELECT COUNT(*) AS cnt FROM users LIMIT 1');
    return cnt > 0;
  }

  async listUsers() {
    const [rows] = await this.pool.query('SELECT * FROM users ORDER BY created_at');
    return rows.map(r => publicUser(rowToUser(r)));
  }

  async findUserByUsername(username) {
    const clean = clampText(username, 120).toLowerCase();
    const [rows] = await this.pool.query(
      'SELECT * FROM users WHERE LOWER(username) = ?', [clean]
    );
    return rows.length ? rowToUser(rows[0]) : undefined;
  }

  async getUserById(userId) {
    const [rows] = await this.pool.query(
      'SELECT * FROM users WHERE id = ?', [userId]
    );
    return rows.length ? rowToUser(rows[0]) : undefined;
  }

  async verifyUser(username, password) {
    const user = await this.findUserByUsername(username);
    if (!user) return null;
    if (!verifyPassword(password, user.passwordHash)) return null;
    return user;
  }

  async createUser({ username, password, role = DEFAULT_ROLE, createdBy = '' } = {}) {
    const cleanUsername = clampText(username, 120);
    if (cleanUsername.length < 3) throw httpError('Tên đăng nhập tối thiểu 3 ký tự.', 400);
    if (String(password || '').length < 6) throw httpError('Mật khẩu tối thiểu 6 ký tự.', 400);
    const cleanRole = ROLES.includes(role) ? role : DEFAULT_ROLE;

    const existing = await this.findUserByUsername(cleanUsername);
    if (existing) throw httpError('Tên đăng nhập đã tồn tại.', 409);

    const id = makeId('usr');
    const now = new Date().toISOString();
    const hash = hashPassword(password);

    await this.pool.query(
      'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, cleanUsername, hash, cleanRole, now]
    );
    return { id, username: cleanUsername, role: cleanRole, createdAt: now };
  }

  async deleteUser(userId) {
    const user = await this.getUserById(userId);
    if (!user) throw httpError('Không tìm thấy người dùng.', 404);

    const [[{ adminCount }]] = await this.pool.query(
      "SELECT COUNT(*) AS adminCount FROM users WHERE role = 'admin'"
    );
    if (user.role === 'admin' && adminCount <= 1) {
      throw httpError('Không thể xóa quản trị viên cuối cùng.', 409);
    }

    await this.pool.query('DELETE FROM users WHERE id = ?', [userId]);

    // Giải phóng category owned bởi user bị xóa
    const [owned] = await this.pool.query(
      'SELECT id FROM categories WHERE owner_id = ?', [userId]
    );
    if (owned.length > 0) {
      await this.pool.query(
        "UPDATE categories SET owner_id = '', owner_name = '' WHERE owner_id = ?",
        [userId]
      );
      this._bump();
    }

    return { deleted: user.username };
  }

  async setUserPassword(userId, password) {
    const user = await this.getUserById(userId);
    if (!user) throw httpError('Không tìm thấy người dùng.', 404);
    if (String(password || '').length < 6) throw httpError('Mật khẩu tối thiểu 6 ký tự.', 400);
    const hash = hashPassword(password);
    await this.pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, userId]);
    return { updated: user.username };
  }

  // ─── audit ───

  async appendAudit(entry) {
    const ts = new Date().toISOString();
    await this.pool.query(
      'INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)',
      [ts, entry.actor || null, entry.action, entry.target || null, entry.detail ? JSON.stringify(entry.detail) : null]
    );
  }

  async listAudit({ limit = 50, cursor = 0 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const safeCursor = Math.max(Number(cursor) || 0, 0);

    const [[{ total }]] = await this.pool.query('SELECT COUNT(*) AS total FROM audit_log');
    const [rows] = await this.pool.query(
      'SELECT * FROM audit_log ORDER BY id DESC LIMIT ? OFFSET ?',
      [safeLimit, safeCursor]
    );

    const entries = rows.map(r => ({
      ts: r.ts,
      actor: r.actor,
      action: r.action,
      target: r.target,
      detail: r.detail ? (typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail) : undefined,
    }));
    const nextCursor = safeCursor + safeLimit < total ? String(safeCursor + safeLimit) : null;
    return { entries, total, nextCursor };
  }

  // ─── private helpers ───

    async _ensureCategory(categoryId, { allowHidden = true } = {}) {
        const cat = await this.findCategory(categoryId);
        if (!cat) throw httpError('Mục không tồn tại.', 404);
        if (!allowHidden && cat.hidden) throw httpError('Mục không tồn tại.', 404);
        return cat;
    }

  // Tách field ngoài 9 cột chuẩn → gom vào extra JSON
  _extractExtra(student) {
    const extra = {};
    let hasExtra = false;
    for (const [key, value] of Object.entries(student)) {
      if (STANDARD_FIELDS.includes(key)) continue;
      if (['categoryId', 'updatedAt'].includes(key)) continue;
      extra[key] = value;
      hasExtra = true;
    }
    return hasExtra ? extra : null;
  }

  async seedAdminIfEmpty() {
    if (await this.hasUsers()) return;
    const { username, password } = config.seedAdmin;
    if (!username || !password) return;
    await this.createUser({ username, password, role: 'admin', createdBy: 'system' });
  }
}