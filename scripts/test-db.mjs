import mysql from 'mysql2/promise';
import { config } from '../server/config.js';
console.log('STORE_DRIVER hiện tại =', config.storeDriver);
console.log('Đang kết nối tới MySQL với cấu hình:');
console.log({ host: config.mysql.host, port: config.mysql.port, user: config.mysql.user, database: config.mysql.database });

try {
  const pool = mysql.createPool({
    host: config.mysql.host,
    port: config.mysql.port,
    user: config.mysql.user,
    password: config.mysql.password,
    database: config.mysql.database,
    charset: config.mysql.charset,
  });

  const conn = await pool.getConnection();
  console.log('✅ Kết nối thành công!');

  // Kiểm tra các bảng tồn tại
  const [tables] = await conn.query('SHOW TABLES');
  console.log('\n📋 Các bảng hiện có:');
  console.table(tables);

  // Đếm dữ liệu
  const [[u]] = await conn.query('SELECT COUNT(*) AS n FROM users');
  const [[c]] = await conn.query('SELECT COUNT(*) AS n FROM categories');
  const [[s]] = await conn.query('SELECT COUNT(*) AS n FROM students');
  console.log(`\n👤 users: ${u.n}  |  📁 categories: ${c.n}  |  🎓 students: ${s.n}`);

  // Kiểm tra cột students có đúng schema không
  const [cols] = await conn.query('SHOW COLUMNS FROM students');
  console.log('\n🧱 Cột của bảng students:');
  console.table(cols.map(c => ({ Field: c.Field, Type: c.Type })));

  conn.release();
  await pool.end();
  process.exit(0);
} catch (err) {
  console.error('❌ Lỗi kết nối:', err.code, '-', err.message);
  process.exit(1);
}