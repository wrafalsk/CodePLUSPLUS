'use strict';

// The two delivery adapters, against stand-ins for the providers. This checks
// that each sends the request the provider documents and handles a refusal;
// it cannot check that the real services accept it.

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

function standIn(reply) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const { status, text } = reply(seen.length);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(text);
    });
  });
  return new Promise((resolve) => server.listen(0, () => resolve({
    seen,
    url: `http://localhost:${server.address().port}`,
    close: () => new Promise((done) => server.close(done)),
  })));
}

// Provider errors are logged for the operator; keep them out of the test output.
function quietly(fn) {
  const original = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  return fn().finally(() => { console.error = original; }).then((value) => ({ value, logged }));
}

test('email through Resend: one authenticated JSON request, and a refusal is not passed on verbatim', async () => {
  const provider = await standIn((n) => (n === 1
    ? { status: 200, text: '{"id":"abc"}' }
    : { status: 403, text: '{"message":"domain not verified: internal-detail"}' }));
  process.env.RESEND_API_URL = `${provider.url}/emails`;
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.MAIL_FROM = 'SpotSwap <signin@example.com>';
  const { sendLoginCode } = require('../server/adapters/email-resend');

  await sendLoginCode('jess@example.com', '123456');
  const [request] = provider.seen;
  assert.strictEqual(request.method, 'POST');
  assert.strictEqual(request.url, '/emails');
  assert.strictEqual(request.headers.authorization, 'Bearer re_test_key');
  assert.match(request.headers['content-type'], /^application\/json/);
  const sent = JSON.parse(request.body);
  assert.strictEqual(sent.from, 'SpotSwap <signin@example.com>');
  assert.deepStrictEqual(sent.to, ['jess@example.com']);
  assert.match(sent.subject, /123456/);
  assert.match(sent.text, /123456/);
  assert.match(sent.text, /10 minutes/);

  const { value: err, logged } = await quietly(() => sendLoginCode('jess@example.com', '654321').catch((e) => e));
  assert.strictEqual(err.status, 502);
  assert.ok(!err.message.includes('internal-detail'), 'the provider’s reason is not shown to the visitor');
  assert.ok(logged.join(' ').includes('internal-detail'), 'but it is logged for the operator');

  delete process.env.RESEND_API_KEY;
  await assert.rejects(() => sendLoginCode('jess@example.com', '111111'), (e) => e.status === 503);
  await provider.close();
});

test('texts through Twilio: one authenticated form request, from a number or a messaging service', async () => {
  const provider = await standIn((n) => (n <= 2
    ? { status: 201, text: '{"sid":"SM1"}' }
    : n === 3
      ? { status: 400, text: '{"code":21211,"message":"Invalid To number"}' }
      : { status: 500, text: 'oops' }));
  process.env.TWILIO_API_URL = provider.url;
  process.env.TWILIO_ACCOUNT_SID = 'ACtest';
  process.env.TWILIO_AUTH_TOKEN = 'secret';
  process.env.TWILIO_FROM = '+15550100000';
  const { sendLoginCode } = require('../server/adapters/sms-twilio');

  await sendLoginCode('+14155550132', '123456');
  let request = provider.seen[0];
  assert.strictEqual(request.method, 'POST');
  assert.strictEqual(request.url, '/2010-04-01/Accounts/ACtest/Messages.json');
  assert.strictEqual(request.headers.authorization, `Basic ${Buffer.from('ACtest:secret').toString('base64')}`);
  assert.match(request.headers['content-type'], /^application\/x-www-form-urlencoded/);
  let form = new URLSearchParams(request.body);
  assert.strictEqual(form.get('To'), '+14155550132');
  assert.strictEqual(form.get('From'), '+15550100000');
  assert.strictEqual(form.get('MessagingServiceSid'), null);
  assert.strictEqual(form.get('Body'), 'Your SpotSwap code is 123456. It expires in 10 minutes.');

  // A messaging service instead of a number, and the line that lets a phone fill the code in.
  process.env.TWILIO_MESSAGING_SERVICE_SID = 'MGtest';
  process.env.APP_DOMAIN = 'spotswap.example';
  await sendLoginCode('+14155550132', '222222');
  form = new URLSearchParams(provider.seen[1].body);
  assert.strictEqual(form.get('MessagingServiceSid'), 'MGtest');
  assert.strictEqual(form.get('From'), null);
  assert.ok(form.get('Body').endsWith('\n\n@spotswap.example #222222'));

  const bad = await quietly(() => sendLoginCode('+14155550000', '333333').catch((e) => e));
  assert.strictEqual(bad.value.status, 400, 'a number the provider refuses is the visitor’s to fix');
  assert.match(bad.value.message, /couldn't text that number/);
  const down = await quietly(() => sendLoginCode('+14155550132', '444444').catch((e) => e));
  assert.strictEqual(down.value.status, 502);

  delete process.env.TWILIO_AUTH_TOKEN;
  await assert.rejects(() => sendLoginCode('+14155550132', '555555'), (e) => e.status === 503);
  await provider.close();
});
