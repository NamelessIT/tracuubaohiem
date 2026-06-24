import readXlsxFile from 'read-excel-file';

const columnAliases = {
  mssv: ['mssv', 'ma so sinh vien', 'masosinhvien', 'student id', 'studentid', 'ma sv', 'ma sinh vien'],
  hoTen: ['ho ten', 'hoten', 'ten sinh vien', 'name', 'full name', 'fullname'],
  lop: ['lop', 'class', 'class name', 'lop hoc'],
  nganh: ['nganh', 'major', 'chuyen nganh'],
  khoa: ['khoa', 'faculty', 'school', 'department'],
  email: ['email', 'mail'],
  sdt: ['sdt', 'so dien thoai', 'phone', 'phone number', 'mobile'],
  trangThai: ['trang thai', 'status', 'tinh trang'],
  ghiChu: ['ghi chu', 'note', 'notes']
};

const aliasLookup = Object.entries(columnAliases).reduce((lookup, [field, aliases]) => {
  for (const alias of aliases) {
    lookup[alias] = field;
  }
  return lookup;
}, {});

export function normalizeHeader(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeValue(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function mapRecord(headers, values) {
  const mapped = {};

  headers.forEach((rawKey, index) => {
    const rawValue = values[index];
    const header = normalizeHeader(rawKey);
    const target = aliasLookup[header] || String(rawKey || `Cot ${index + 1}`).trim();
    const value = normalizeValue(rawValue);
    if (value) {
      mapped[target] = value;
    }
  });

  if (mapped.mssv) {
    mapped.mssv = mapped.mssv.toUpperCase();
  }

  return mapped;
}

function rowsToRecords(rows) {
  const nonEmptyRows = rows.filter((row) => row.some((value) => normalizeValue(value)));
  if (!nonEmptyRows.length) return [];

  const [headers, ...body] = nonEmptyRows;
  return body
    .map((row) => mapRecord(headers, row))
    .filter((record) => Object.values(record).some(Boolean));
}

function parseCsvLine(line) {
  const values = [];
  let current = '';
  let insideQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"' && insideQuotes && next === '"') {
      current += '"';
      index += 1;
    } else if (char === '"') {
      insideQuotes = !insideQuotes;
    } else if (char === ',' && !insideQuotes) {
      values.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  values.push(current);
  return values;
}

async function parseCsvFile(file) {
  const text = await file.text();
  const rows = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => parseCsvLine(line));
  return rowsToRecords(rows);
}

export async function parseStudentFile(file) {
  const fileName = file.name.toLowerCase();

  if (fileName.endsWith('.xls') && !fileName.endsWith('.xlsx')) {
    throw new Error('Chỉ hỗ trợ file .xlsx hoặc .csv. Vui lòng chuyển file .xls sang .xlsx.');
  }

  if (fileName.endsWith('.csv')) {
    return parseCsvFile(file);
  }

  if (fileName.endsWith('.xlsx')) {
    const rows = await readXlsxFile(file);
    return rowsToRecords(rows);
  }

  throw new Error('Chỉ hỗ trợ file .xlsx hoặc .csv.');
}
