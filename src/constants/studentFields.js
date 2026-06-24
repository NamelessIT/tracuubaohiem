export const fields = [
  { key: 'mssv', label: 'MSSV', required: true },
  { key: 'hoTen', label: 'Họ tên' },
  { key: 'lop', label: 'Lớp' },
  { key: 'nganh', label: 'Ngành' },
  { key: 'khoa', label: 'Khoa' },
  {
    key: 'email',
    label: 'Email',
    type: 'email',
    title: 'Địa chỉ email hợp lệ (ví dụ: ten@truong.edu.vn)'
  },
  {
    key: 'sdt',
    label: 'Số điện thoại',
    pattern: '[0-9+\\-\\s()]{7,15}',
    title: 'Số điện thoại hợp lệ (7–15 ký tự, gồm chữ số, +, -, dấu cách)'
  },
  { key: 'trangThai', label: 'Trạng thái' },
  { key: 'ghiChu', label: 'Ghi chú' }
];

export const visibleFieldKeys = new Set(fields.map((field) => field.key));
