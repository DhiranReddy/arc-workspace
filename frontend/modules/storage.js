export const storage = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(`aas_${key}`)) ?? fallback;
  } catch {
    return fallback;
  }
};

/** Read a value that is deliberately stored as plain text, such as the token. */
export const rawStorage = (key, fallback = '') => {
  try {
    return localStorage.getItem(`aas_${key}`) ?? fallback;
  } catch {
    return fallback;
  }
};

export const persistKeys = (state, keys) => {
  for (const key of keys) {
    try {
      localStorage.setItem(`aas_${key}`, JSON.stringify(state[key]));
    } catch {
      // The workspace remains usable in private modes and when the cache quota
      // is full. The server, rather than this optional cache, owns saved work.
    }
  }
};

export const persistRaw = (key, value) => {
  try {
    if (value) localStorage.setItem(`aas_${key}`, value);
    else localStorage.removeItem(`aas_${key}`);
  } catch {
    // Keep the live in-memory session even when browser persistence is denied.
  }
};
