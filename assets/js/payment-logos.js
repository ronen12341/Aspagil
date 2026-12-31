/*
 * Wallet logos on the payment choice (checkout + order form).
 * Apple Pay on iPhone, Google Pay on Android, both on a computer.
 * Tapping a logo selects card payment and presses the page's own "pay now"
 * button, so every check and price rule stays in one place. The real wallet
 * button is on Sumit's secure page.
 */
(function () {
  var box = document.querySelector('.pay-wallets');
  if (!box) return;
  var submit = document.getElementById(box.getAttribute('data-submit'));
  var ua = navigator.userAgent;
  var only = /iPhone|iPad|iPod/.test(ua) ? 'apple' : /Android/.test(ua) ? 'google' : '';

  Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) {
    if (only && b.getAttribute('data-wallet') !== only) { b.style.display = 'none'; return; }
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (!submit || submit.disabled) return;
      var card = document.querySelector('input[name="paymentMethod"][value="online"]');
      if (card && !card.checked) {
        card.checked = true;
        card.dispatchEvent(new Event('change', { bubbles: true }));
      }
      submit.click();
      // The order form writes its messages under the button; bring them into view.
      setTimeout(function () {
        var s = document.getElementById('quote-status');
        if (s && s.style.display !== 'none') s.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
    });
  });

  // Accepted cards are only relevant to card payment.
  var accepted = document.querySelector('.pay-accepted');
  function sync() {
    var r = document.querySelector('input[name="paymentMethod"]:checked');
    if (accepted) accepted.style.display = r && r.value === 'bank' ? 'none' : '';
  }
  Array.prototype.forEach.call(document.querySelectorAll('input[name="paymentMethod"]'), function (r) {
    r.addEventListener('change', sync);
    r.addEventListener('click', sync);
  });
  sync();
})();
