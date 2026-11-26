'use strict';
// API 오류. 응답 형식: { error: { code, message, ...extra } }
// extra 예: VALIDATION_ERROR의 fields, VERSION_CONFLICT의 current.
class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}

module.exports = { ApiError };
