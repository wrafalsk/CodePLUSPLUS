// Controls that exist only in the standalone demo: an explanation banner, the
// switch for the made-up neighbors, a way to trigger the "someone else took
// the spot" edge case, a pretend phone for location, and a grace-period dial.
(function () {
  'use strict';

  const demo = window.SpotSwapDemo;
  const $ = (sel) => document.querySelector(sel);

  // Somewhere well known to stand, for anyone who would rather not share
  // where they really are: outside the Empire State Building.
  const SAMPLE_PLACE = { lat: 40.7484, lng: -73.9857 };

  function box(className, html) {
    const el = document.createElement('div');
    el.className = className;
    el.innerHTML = html; // fixed text from this file, never user input
    return el;
  }

  $('header').after(box('note',
    '<strong>Standalone demo.</strong> The "server", its accounts and the neighbors are all made up and ' +
    'live in this browser\'s storage; sign-in codes appear on screen instead of being emailed. The one ' +
    'thing fetched from the internet is the map itself — OpenStreetMap\'s map, served by OpenFreeMap, ' +
    'which sees the area you look at and nothing else. <strong>Open this file in a second tab</strong> and sign in with a ' +
    'different email to be a second real person.'));

  // The terms and privacy pages are served by the real server. A file has
  // nowhere to serve them from, so here their names are just words.
  for (const link of document.querySelectorAll('.legal a[href^="/"]')) link.replaceWith(link.textContent);

  // ---------- a sample place, instead of your real location ----------

  const sample = document.createElement('button');
  sample.type = 'button';
  // Not the "locate" class: those buttons are hidden where the browser has no
  // location to offer, which is exactly when this one is wanted.
  sample.style.cssText = 'width:100%;margin-top:.5rem';
  sample.textContent = '🗽 Demo: use a sample location (Midtown Manhattan)';
  sample.addEventListener('click', () => {
    // Borrow the real "use my current location" button, with a pretend phone
    // standing in the sample place for the moment it takes its one reading.
    demo.pretendToBeAt(SAMPLE_PLACE);
    $('#btn-area-locate').click();
    demo.stopPretending();
  });
  $('#btn-area-locate').after(sample);

  // ---------- the edge case, from the taker's side ----------

  // Shown under the "You're taking a spot" card when the leaver is a demo neighbor.
  const strip = box('note warn',
    '<p><strong>Try the edge case.</strong> <span id="demo-lost-text"></span></p>' +
    '<button type="button" id="btn-demo-lost">Someone else takes this spot</button>');
  strip.hidden = true;
  $('#my-request-card').after(strip);

  // ---------- demo controls ----------

  const panel = box('note',
    '<p><strong>Demo controls</strong></p>' +
    '<label class="check"><input type="checkbox" id="demo-autoplay"><span>Neighbors join in on their own: one ' +
    'offers a spot a few seconds after you ask for one, and one takes the spot you announce. Turn this off ' +
    'to play both sides yourself in two tabs.</span></label>' +
    '<button type="button" id="btn-demo" class="big">🧑‍🤝‍🧑 Add a neighbor\'s spot to the list</button>' +
    '<button type="button" id="btn-demo-drive" class="big">🚗 Act out driving in from 30 minutes away</button>' +
    '<p class="small muted" id="demo-drive-text" style="margin:.5rem 0 0">Uses a pretend phone and switches ' +
    'location to Always. Then tap <em>Find me a spot</em> → <em>I\'m on my way</em> → <em>Estimate from where ' +
    'I am</em>, and choose <em>when I\'m 15 minutes away</em>. The drive takes about a minute.</p>' +
    '<p class="small muted" style="margin:.75rem 0 0">"Warming up" window: ' +
    '<input id="demo-grace" type="number" min="1" max="60" ' +
    'style="display:inline-block;width:4.5rem;margin:0 .25rem;padding:.3rem .5rem"> minutes</p>');
  $('#location-settings').before(panel);

  function chooseLocationMode(mode) {
    const radio = $(`input[name=locationMode][value=${mode}]`);
    if (radio.checked) return;
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const driveButton = $('#btn-demo-drive');
  let pretending = false;
  driveButton.addEventListener('click', async () => {
    if (pretending) {
      demo.stopPretending();
      chooseLocationMode('ask');
      window.toast('Pretend phone off. Location is back to "only when I tap".');
    } else if (await demo.pretendToDriveIn(30, 75)) {
      chooseLocationMode('always'); // the app asks the (pretend) phone, as it would a real one
    }
    update();
  });

  async function update() {
    const status = await demo.status();
    strip.hidden = !status.matchedWithNeighbor;
    if (status.matchedWithNeighbor) {
      $('#demo-lost-text').textContent =
        `Pretend a driver who isn't on SpotSwap pulls into ${status.leaverName}'s spot before you get there, ` +
        `and ${status.leaverName} cancels the swap.`;
    }
    pretending = status.pretending === 'driving';
    driveButton.textContent = pretending
      ? '🛑 Stop pretending to drive'
      : '🚗 Act out driving in from 30 minutes away';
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
    const blocks = added.blocks < 1 ? 'right by your pin' : `about ${added.blocks} block${added.blocks === 1 ? '' : 's'} from your pin`;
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
