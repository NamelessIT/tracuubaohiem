import { fields, visibleFieldKeys } from '../constants/studentFields.js';

export default function StudentDetails({ student }) {
  if (!student) return null;

  const extras = Object.entries(student).filter(
    ([key, value]) => !visibleFieldKeys.has(key) && value
  );

  return (
    <section className="result-panel" aria-label="Thông tin sinh viên">
      <div className="result-heading">
        <div>
          <p className="eyebrow">Kết quả tra cứu</p>
          <h2>{student.hoTen || 'Chưa có họ tên'}</h2>
        </div>
        <span className="mssv-badge">{student.mssv}</span>
      </div>

      <div className="detail-grid">
        {fields
          .filter((field) => field.key !== 'mssv')
          .map((field) => (
            <div className="detail-item" key={field.key}>
              <span>{field.label}</span>
              <strong>{student[field.key] || 'Chưa cập nhật'}</strong>
            </div>
          ))}

        {extras.map(([key, value]) => (
          <div className="detail-item" key={key}>
            <span>{key}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
    </section>
  );
}
