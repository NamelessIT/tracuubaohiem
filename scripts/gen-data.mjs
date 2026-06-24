// Generates a university-scale dataset for stress testing.
// Usage: node scripts/gen-data.mjs [studentsPerCategory] [numCategories]
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const perCat = Number(process.argv[2] || 10000);
const numCat = Number(process.argv[3] || 5);

const ho = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Huỳnh', 'Phan', 'Vũ', 'Võ', 'Đặng', 'Bùi', 'Đỗ', 'Hồ', 'Ngô', 'Dương'];
const dem = ['Văn', 'Thị', 'Hữu', 'Đức', 'Minh', 'Thanh', 'Quang', 'Ngọc', 'Thu', 'Gia'];
const ten = ['An', 'Bình', 'Cường', 'Dũng', 'Em', 'Phúc', 'Giang', 'Hà', 'Khoa', 'Lan', 'Mai', 'Nam', 'Oanh', 'Phương', 'Quân', 'Sơn', 'Trang', 'Uyên', 'Vy', 'Xuân'];
const nganhList = ['CNTT', 'Kế toán', 'Quản trị kinh doanh', 'Ngôn ngữ Anh', 'Cơ khí', 'Điện tử', 'Marketing', 'Luật'];
const trangThaiList = ['Đang học', 'Bảo lưu', 'Tốt nghiệp', 'Nghỉ học'];

function pick(arr, i) {
  return arr[i % arr.length];
}

const now = new Date().toISOString();
const categories = [];
const students = [];

for (let c = 0; c < numCat; c += 1) {
  const id = `cat_test_${c}`;
  categories.push({ id, name: `Khóa ${2018 + c}`, createdAt: now, updatedAt: now });
  for (let s = 0; s < perCat; s += 1) {
    const global = c * perCat + s;
    const mssv = `${2018 + c}${String(s + 1).padStart(6, '0')}`;
    const hoTen = `${pick(ho, global)} ${pick(dem, global >> 2)} ${pick(ten, global >> 1)}`;
    students.push({
      mssv,
      hoTen,
      lop: `${(2018 + c) % 100}${pick(['CNTT', 'KT', 'QT', 'CK'], s)}${(s % 5) + 1}`,
      nganh: pick(nganhList, global),
      khoa: pick(['Khoa CNTT', 'Khoa Kinh tế', 'Khoa Kỹ thuật'], global),
      email: `${mssv.toLowerCase()}@sv.edu.vn`,
      sdt: `09${String(10000000 + global).slice(0, 8)}`,
      trangThai: pick(trangThaiList, global),
      ghiChu: '',
      updatedAt: now,
      categoryId: id
    });
  }
}

const out = path.join(__dirname, '..', 'data', 'students.json');
await writeFile(out, `${JSON.stringify({ categories, students }, null, 2)}\n`, 'utf8');
console.log(`Wrote ${students.length.toLocaleString()} students across ${categories.length} categories to ${out}`);
