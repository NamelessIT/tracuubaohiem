const csrfStorageKey = 'tracuu.csrfToken';

export function getCsrfToken() {
  return sessionStorage.getItem(csrfStorageKey) || '';
}

export function setCsrfToken(token) {
  if (token) {
    sessionStorage.setItem(csrfStorageKey, token);
  } else {
    sessionStorage.removeItem(csrfStorageKey);
  }
}

export function clearCsrfToken() {
  sessionStorage.removeItem(csrfStorageKey);
}

export function csrfHeaders() {
  const token = getCsrfToken();
  return token ? { 'x-csrf-token': token } : {};
}

export async function requestJson(url, options = {}) {
  const { headers = {}, ...restOptions } = options;
  const hasBody = typeof restOptions.body !== 'undefined';
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...restOptions,
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    }
  });

  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      // Server returned non-JSON (e.g. an HTML error page from a stale server or
      // a proxy). Surface a clear message instead of a cryptic JSON parse error.
      const error = new Error(
        `Máy chủ trả về dữ liệu không hợp lệ (HTTP ${response.status}). Hãy thử khởi động lại server hoặc tải lại trang.`
      );
      error.status = response.status;
      throw error;
    }
  }

  if (!response.ok) {
    const error = new Error(payload.message || 'Không thể xử lý yêu cầu.');
    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload;
}
