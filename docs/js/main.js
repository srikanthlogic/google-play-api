document.addEventListener('DOMContentLoaded', () => {
  // Primary-nav highlighting is rendered server-side (class="is-active").
  // This keeps it correct if a page is opened from a path the template
  // did not anticipate (e.g. /docs served without the trailing slash).
  const path = window.location.pathname;
  const file = path.split('/').pop();
  const sectionFor = (p) => {
    if (p === '/' || p === '') return 'product';
    if (file === 'business.html' || file === 'billing.html') return 'business';
    if (file === 'pricing.html') return 'pricing';
    if (['developers.html', 'endpoints.html', 'graphql.html', 'auth.html',
      'errors.html', 'throttling.html', 'localization.html'].includes(file)) return 'developers';
    return 'docs';
  };
  const section = sectionFor(path);
  document.querySelectorAll('.topbar nav a[data-nav]').forEach((a) => {
    const active = a.dataset.nav === section;
    a.classList.toggle('is-active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
});
