// Keeps the pages clear of the status bar and the navigation bar: sets --safe-top, --safe-bottom and
// --effective-bottom, which css/site.css uses. Included on every page (index, offline and error)
document.addEventListener('deviceready', function () {
   Insets.applyCssVars()
     .then(function (ins) {
       console.log("[InsetsPlugin] Final insets in app code:", JSON.stringify(ins));
     })
     .catch(function (err) {
       console.error("[InsetsPlugin] Failed to get insets:", err);
     });

  // Re-apply on orientation changes / viewport resize
  window.addEventListener('resize', function () {
    Insets.applyCssVars().catch(console.warn);
  });
});
