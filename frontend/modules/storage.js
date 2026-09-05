export const storage = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(`aas_${key}`)) ?? fallback;
  } catch {
    return fallback;
  }
};

export const persistKeys = (state, keys) => {
  keys.forEach((key) => localStorage.setItem(`aas_${key}`, JSON.stringify(state[key])));
};
