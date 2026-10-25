// Native workspace discovery arrives at the public origin with a one-time email
// fragment. Move it to the product before that fragment is consumed and erased.
if (new URLSearchParams(location.hash.slice(1)).has('arc-email')) {
  location.replace(`/login${location.hash}`);
}

// Returning teammates belong in the product, not back in the sales journey.
try {
  if (localStorage.getItem('aas_token')) location.replace('/app');
} catch {
  // Storage may be unavailable in a hardened browser; navigation still works.
}

document.querySelectorAll('a[href^="#"]').forEach((link) => {
  link.addEventListener('click', (event) => {
    const target = document.querySelector(link.hash);
    if (!target) return;
    event.preventDefault();
    target.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  });
});
