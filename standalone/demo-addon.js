// Controls that exist only in the standalone demo: an explanation banner, the
// switch for the made-up neighbors, a way to trigger the "someone else took
// the spot" edge case, and a grace-period dial.
(function () {
  'use strict';

  const demo = window.SpotSwapDemo;
  const $ = (sel) => document.querySelector(sel);

  function box(className, html) {
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html; // fixed text from this file, never user input
    return el;
  }

  $('header').after(box('note',
    '<strong>Standalone demo.</strong> Nothing leaves this browser: the "server" and its accounts live in ' +
    'this browser\'s storage, sign-in codes appear on screen instead of being emailed, and the neighbors ' +
    'are made up. <strong>Open this file in a second tab</strong> and sign in with a different email to ' +
    'be a second real person.'));

  // Shown under the "You're taking a spot" card when the leaver is a demo neighbor.
  const strip = box('note warn',
    '<p><strong>Try the edge case.</strong> <span id="demo-lost-text"></span></p>' +
    '<button type="button" id="btn-demo-lost">Someone else takes this spot</button>');
  strip.hidden = true;
  $('#my-request-card').after(strip);

  const panel = box('note',
    '<p><strong>Demo controls</strong></p>' +
    '<label class="check"><input type="checkbox" id="demo-autoplay"><span>Neighbors join in on their own: one ' +
    'offers a spot a few seconds after you ask for one, and one takes the spot you announce. Turn this off ' +
    'to play both sides yourself in two tabs.</span></label>' +
    '<button type="button" id="btn-demo" class="big">🧑‍🤝‍🧑 Add a neighbor\'s spot to the list</button>' +
    '<p class="small muted" style="margin:.75rem 0 0">"Warming up" window: ' +
    '<input id="demo-grace" type="number" min="1" max="60" ' +
    'style="display:inline-block;width:4.5rem;margin:0 .25rem;padding:.3rem .5rem"> minutes</p>');
  $('.account-links').before(panel);

  async function update() {
    const status = await demo.status();
    strip.hidden = !status.matchedWithNeighbor;
    if (status.matchedWithNeighbor) {
      $('#demo-lost-text').textContent =
        `Pretend a driver who isn't on SpotSwap pulls into ${status.leaverName}'s spot before you get there, ` +
        `and ${status.leaverName} cancels the swap.`;
    }
  }
  demo.onChange(update);
  setInterval(update, 1500);
  update();

  $('#btn-demo-lost').addEventListener('click', () => demo.neighborLosesSpot());

  const FIT_TEXT = {
    fits: 'it fits your car',
    tight: "it's a tight fit for your car",
    'too-big': "it's too small for your car",
  };

  $('#btn-demo').addEventListener('click', async () => {
    const added = await demo.addNeighborSpot();
    if (!added) return;
    const blocks = `${added.blocks} block${added.blocks === 1 ? '' : 's'} from your pin`;
    window.toast(`${added.name} is leaving in a ${added.car}, ${blocks} — ${FIT_TEXT[added.fit]}` +
      `${added.inRange ? '' : ', and further than you said you would walk'}.`);
  });

  const autoplay = $('#demo-autoplay');
  autoplay.checked = demo.autoplay();
  autoplay.addEventListener('change', () => demo.setAutoplay(autoplay.checked));

  const grace = $('#demo-grace');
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
  $('.account-links').append(reset);
})();
