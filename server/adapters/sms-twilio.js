'use strict';

// Sends sign-in codes by text message through Twilio (twilio.com).
//
//   SMS_MODULE=server/adapters/sms-twilio.js
//   TWILIO_ACCOUNT_SID=AC...
//   TWILIO_AUTH_TOKEN=...
//   TWILIO_FROM=+15550100000            the number the texts come from, or
//   TWILIO_MESSAGING_SERVICE_SID=MG...  a Messaging Service to send through
//   APP_DOMAIN=spotswap.example         optional; see below
//
// One HTTPS request per text. Before texts to US numbers are delivered, the
// sending number has to be registered with the carriers for app-to-person
// messaging (A2P 10DLC) or be a verified toll-free number; that is done in
// Twilio's console and takes days, so start it early.
//
// With APP_DOMAIN set, the text ends with a line that lets a phone offer to
// fill the code into the page at that address by itself.

const DEFAULT_BASE = 'https://api.twilio.com';

async function sendLoginCode(phone, code) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM;
  const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
  if (!sid || !token || !(from || service)) {
    throw Object.assign(new Error('text message delivery is not configured on this server'), { status: 503 });
  }

  const domain = (process.env.APP_DOMAIN || '').trim();
  const form = new URLSearchParams({
    To: phone,
    Body: `Your SpotSwap code is ${code}. It expires in 10 minutes.${domain ? `\n\n@${domain} #${code}` : ''}`,
  });
  if (service) form.set('MessagingServiceSid', service);
  else form.set('From', from);

  const base = process.env.TWILIO_API_URL || DEFAULT_BASE;
  const res = await fetch(`${base}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    console.error(`text message provider answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    // 400 is how the provider says the number itself is the problem.
    throw Object.assign(
      new Error("we couldn't text that number — check it, or use your email instead"),
      { status: res.status === 400 ? 400 : 502 }
    );
  }
}

module.exports = { sendLoginCode };
