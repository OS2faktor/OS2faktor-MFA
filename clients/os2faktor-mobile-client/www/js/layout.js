/// Layout
/// ======
/// The pages scroll in the space between the navbar and the fixed footer (see .main-screen,
/// .scroll-screen and #navbar in site.css). How tall the navbar and footer are depends on the
/// font size and display size chosen on the phone, so they are measured here and passed on to
/// the CSS as --header-height and --footer-height
(function() {
  var PAGES = '#main, #pinlogin, #deviceBlocked';

  function update() {
    var page = $(PAGES).filter(':visible').first();
    if (page.length == 0) {
      return;
    }

    // the open menu is part of the header row, but the pages are measured without it
    var header = page.find('.row.border-bottom').first();
    var menu = header.find('.navbar-collapse:visible');
    var headerHeight = header.outerHeight() - (menu.length > 0 ? menu.outerHeight(true) : 0);
    var footerHeight = page.find('.footer.fixed').first().outerHeight();

    document.documentElement.style.setProperty('--header-height', Math.ceil(headerHeight) + 'px');
    document.documentElement.style.setProperty('--footer-height', Math.ceil(footerHeight) + 'px');
  }

  $(document).ready(function() {
    // fires when a page is shown (its size changes from 0) and when the font size changes. ResizeObserver needs
    // WebView 64+, older WebViews only measure on resize, otherwise the CSS falls back to the normal heights
    if (window.ResizeObserver) {
      var observer = new ResizeObserver(update);
      $(PAGES).find('.row.border-bottom, .footer.fixed').each(function() {
        observer.observe(this);
      });
    }

    window.addEventListener('resize', update);
  });
})();
