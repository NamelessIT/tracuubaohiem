# Tra cứu sinh viên

Ứng dụng React Vite + Express cho 2 luồng:

- `/client`: sinh viên chọn một mục, rồi nhập **đúng và đầy đủ MSSV** để tra cứu trong mục đó (khớp tuyệt đối, không tìm theo tên hay một phần — tránh dò/duyệt danh sách).
- `/admin`: bộ phận học vụ đăng nhập, tạo mục, import `.xlsx/.csv`, thêm/sửa/xóa sinh viên theo từng mục.

Dữ liệu hiện lưu tại `data/students.json`. Đây là storage tạm thời cho một Node process; production nhiều instance nên chuyển sang PostgreSQL.

## Chạy local

```bash
npm install
npm run dev
```

Mở:

- Client: `http://localhost:5173/client`
- Admin: `http://localhost:5173/admin`

Dev login mặc định nếu chưa có `.env`: `admin / admin123` (được seed tự động làm
admin đầu tiên).

Kiểm tra trước khi deploy:

```bash
npm run lint   # ESLint (rào chắn tự động)
npm run ci     # lint + build + npm audit
```

## Chạy production

Tạo `.env` từ `.env.example`, đổi `ADMIN_PASSWORD` và `SESSION_SECRET`, rồi chạy:

```bash
npm run build
npm run start
```

Mặc định app chạy ở `http://localhost:8080`.

## File import

Hỗ trợ `.xlsx`, `.csv`. Không hỗ trợ `.xls`; hãy mở file cũ và lưu lại thành `.xlsx`.

Các cột thường dùng:

- `mssv`, `MSSV`, `Mã số sinh viên`
- `hoTen`, `Họ tên`, `Tên sinh viên`
- `lop`, `Lớp`
- `nganh`, `Ngành`
- `khoa`, `Khoa`
- `email`
- `sdt`, `Số điện thoại`
- `trangThai`, `Trạng thái`
- `ghiChu`, `Ghi chú`

Cột ngoài danh sách vẫn được giữ và hiển thị trong chi tiết sinh viên.

## Kiến trúc server (module hóa)

Logic server tách khỏi `server.mjs` (chỉ còn tầng HTTP/route) thành `server/`:

- `config.js` — gom toàn bộ cấu hình từ env.
- `lib/` — `text`, `students` (chuẩn hóa), `fsAtomic` (ghi atomic + retry), `password` (scrypt).
- `auth.js` — session HMAC, cookie, middleware `requireAuth` / `requireRole` / `requireCsrf`.
- `cache/searchCache.js` — cache tra cứu (in-memory, interface async sẵn cho Redis).
- `store/` — **`DataStore.js` là interface trừu tượng**; `JsonDataStore.js` là bản
  cài JSON; `index.js` là factory chọn theo `STORE_DRIVER`. Muốn lên PostgreSQL chỉ
  cần thêm `PostgresDataStore` cài đúng interface, không phải đụng route.

## Tài khoản, phân quyền và nhật ký (multi-user)

- Nhiều tài khoản, mỗi người một đăng nhập riêng (mật khẩu băm bằng scrypt, lưu
  `data/users.json`). `ADMIN_USERNAME`/`ADMIN_PASSWORD` chỉ dùng để **seed admin
  đầu tiên** lần chạy đầu.
- Hai vai trò: **admin** (toàn quyền + quản lý người dùng + xem nhật ký) và
  **staff/học vụ** (quản lý mục/sinh viên/import, không quản lý người dùng).
- **Phân quyền theo chủ sở hữu**: mỗi mục có `ownerId` (người tạo). Staff chỉ
  thấy và quản lý **mục do chính mình tạo** (cùng sinh viên trong đó); thao tác
  lên mục của staff khác trả `403`. Admin quản lý mọi mục. Mục cũ chưa có chủ
  (tạo trước khi bật tính năng) chỉ admin quản lý được. Trang tra cứu công khai
  `/client` vẫn thấy **mọi mục** (không lộ `ownerId`).
- **Audit log** ghi append-only (`data/audit.log`): ai đăng nhập/đăng xuất, tạo/xóa
  mục, import, thêm/sửa/xóa sinh viên, tạo/xóa người dùng — kèm thời gian, người
  thực hiện, IP. Admin xem trong trang quản trị ("Nhật ký hoạt động").
- Trang admin có khu "Người dùng & phân quyền" (chỉ admin) để tạo/xóa tài khoản;
  không thể tự xóa mình hoặc xóa admin cuối cùng.

## Logging

- Logger có cấu trúc (mỗi dòng một JSON): mỗi request ghi method/path/status/ms/ip/user;
  lỗi 5xx ghi kèm stack ở dev. Đặt `LOG_FILE` để ghi thêm ra file.

## Security baseline

- Mỗi người một tài khoản, mật khẩu băm scrypt; phân quyền admin/staff; audit log.
- Admin dùng HttpOnly SameSite session cookie và CSRF header.
- Public search, login, admin mutation và import đều có rate limit.
- Response có Helmet security headers khi chạy production.
- JSON write dùng hàng đợi ghi, atomic rename và backup trước thao tác destructive.

## Hiệu năng và rate limit ở quy mô lớn

- Server dựng sẵn chỉ mục tìm kiếm (đã chuẩn hóa dấu) một lần khi nạp/ghi dữ
  liệu, nên mỗi lượt tra cứu chỉ quét chuỗi thay vì chuẩn hóa lại toàn bộ sinh
  viên — giữ event loop mượt khi đông sinh viên cùng tra cứu một mục lớn.
- Client tra cứu có debounce (450ms) + AbortController + sequence guard; nút
  "Tìm"/Enter có throttle chống bấm liên tục; danh sách admin cũng hủy request
  cũ khi đổi mục/bấm liên tục.
- Có 2 lớp cache cho tra cứu công khai: cache phía server (in-memory, tự xóa khi
  dữ liệu thay đổi, có thể thay bằng Redis khi chạy nhiều instance) và cache
  phía client trong tab (MSSV lặp lại trả về tức thì, không gọi lại API).
- Tra cứu công khai chỉ chấp nhận **đúng và đầy đủ MSSV** (khớp tuyệt đối O(1)
  theo `(mục, MSSV)`), không tìm theo tên hay một phần, không đổ sẵn danh sách —
  nên endpoint công khai không thể bị dùng để dò/duyệt dữ liệu cá nhân. Tìm theo
  tên/lớp/ngành chỉ có ở trang admin (đã đăng nhập).
- Rate limit theo IP. Trong mạng campus nhiều sinh viên dùng chung một IP NAT,
  nên `PUBLIC_RATE_LIMIT_PER_MINUTE` và `SEARCH_RATE_LIMIT_PER_MINUTE` mặc định
  để rộng (600/phút). Nếu cả tòa nhà sau một IP, hãy tăng thêm trong `.env`.
