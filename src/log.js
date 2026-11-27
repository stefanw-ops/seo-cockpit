// Safe logging for a public repo.
//
// The Actions log is public. It may only contain fixed messages, site numbers
// and counts: never queries, URLs, domains or per-site figures. To make that
// hard to break by accident, `log` accepts a fixed message plus numeric or
// boolean fields only, and throws on anything else.

const SAFE_WORD = /^[a-z_]{1,24}$/; // short internal words like task names

export function log(message, fields = {}) {
  if (typeof message !== 'string' || /[./:@]/.test(message)) {
    throw new Error('log: message must be a fixed text without dots, slashes, colons or @');
  }
  const parts = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!SAFE_WORD.test(key)) throw new Error('log: field name not allowed');
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(`${key}=${value}`);
    else if (typeof value === 'boolean') parts.push(`${key}=${value}`);
    else if (typeof value === 'string' && SAFE_WORD.test(value)) parts.push(`${key}=${value}`);
    else throw new Error(`log: value for "${key}" is not a number, boolean or safe word`);
  }
  console.log(parts.length ? `${message} ${parts.join(' ')}` : message);
}

// Error with a message that is safe to print. Details go to sync_log only.
export class SafeError extends Error {
  constructor(safeMessage, detail = '') {
    super(safeMessage);
    this.name = 'SafeError';
    this.safeMessage = safeMessage;
    this.detail = String(detail).slice(0, 1000);
  }
}

// Tell the Actions runner to hide a derived secret (e.g. an access token)
// if it ever shows up in output. Only does anything inside Actions.
export function mask(value) {
  if (process.env.GITHUB_ACTIONS === 'true' && value) {
    console.log(`::add-mask::${value}`);
  }
}
