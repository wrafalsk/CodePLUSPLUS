// Extra controls that exist only in the standalone demo: an explanation
// banner, a "demo neighbor" generator, and a grace-period dial.
(function () {
  'use strict';

  const demo = window.SpotSwapDemo;

  const banner = document.createElement('div');
  banner.className = 'note';
  banner.innerHTML =
    '<strong>Standalone demo.</strong> Nothing leaves this browser: the "server" and its accounts ' +
    'live in this browser\'s storage, and sign-in codes appear on screen instead of being emailed. ' +
    '<strong>Open this file in a second tab</strong> and sign in with a different email to be another neighbor.';
  document.querySelector('header').after(banner);

  const panel = document.createElement('div');
  panel.innerHTML =
    '<button id="btn-demo" class="big">🧑‍🤝‍🧑 Add a demo neighbor\'s spot</button>' +
    '<p class="small muted" style="margin:.75rem 0 0">Demo setting — "warming up" window: ' +
    '<input id="demo-grace" type="number" min="1" max="60" ' +
    'style="display:inline-block;width:4.5rem;margin:0 .25rem;padding:.3rem .5rem"> minutes</p>';
  document.querySelector('#grace-note').before(panel);

  const FIT_TEXT = {
    fits: 'it fits your car',
    tight: "it's a tight fit for your car",
    'too-big': "it's too small for your car",
  };

  panel.querySelector('#btn-demo').addEventListener('click', () => {
    const added = demo.addNeighbor();
    if (added) window.toast(`${added.name} is leaving in a ${added.car} — ${FIT_TEXT[added.fit]}.`);
  });

  const grace = panel.querySelector('#demo-grace');
  grace.value = demo.graceMinutes();
  grace.addEventListener('change', () => {
    demo.setGraceMinutes(grace.value);
    location.reload();
  });

  const reset = document.createElement('button');
  reset.className = 'link';
  reset.textContent = 'Reset demo data';
  reset.addEventListener('click', () => {
    if (confirm('Erase every demo account and spot stored in this browser?')) {
      demo.reset();
      location.reload();
    }
  });
  document.querySelector('.account-links').append(reset);
})();
