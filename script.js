/* Language toggle — DE/EN */
(function () {
  let currentLang = 'de';
  const toggle = document.getElementById('langToggle');

  function applyLang(lang) {
    document.documentElement.lang = lang;
    toggle.textContent = lang === 'de' ? 'EN' : 'DE';

    document.querySelectorAll('[data-de]').forEach(el => {
      const text = el.getAttribute('data-' + lang);
      if (text) el.innerHTML = text;
    });

    // Update email href if it changes (static here, but future-proof)
    document.querySelectorAll('a[href^="mailto"]').forEach(el => {
      const enHref = el.getAttribute('data-href-en');
      const deHref = el.getAttribute('data-href-de');
      if (lang === 'en' && enHref) el.href = enHref;
      if (lang === 'de' && deHref) el.href = deHref;
    });
  }

  toggle.addEventListener('click', function () {
    currentLang = currentLang === 'de' ? 'en' : 'de';
    applyLang(currentLang);
  });

  // Subtle nav background on scroll
  const nav = document.querySelector('.nav');
  window.addEventListener('scroll', function () {
    nav.style.borderBottomColor = window.scrollY > 20
      ? 'rgba(255,255,255,0.09)'
      : 'rgba(255,255,255,0.07)';
  }, { passive: true });
})();
