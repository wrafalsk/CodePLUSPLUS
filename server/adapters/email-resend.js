'use strict';

// Sends sign-in codes by email through Resend (resend.com).
//
//   MAILER_MODULE=server/adapters/email-resend.js
//   RESEND_API_KEY=re_...                       from the Resend dashboard
//   MAIL_FROM="SpotSwap <signin@your-domain>"   an address on a domain verified there
//
// One HTTPS request per email is all there is to it, so the app still has
// nothing to install. Any other provider can be used by writing a file with
// the same single export and pointing MAILER_MODULE at it.

const DEFAULT_URL = 'https://api.resend.com/emails';

async function sendLoginCode(email, code) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) {
    throw Object.assign(new Error('email delivery is not configured on this server'), { status: 503 });
  }
  const res = await fetch(process.env.RESEND_API_URL || DEFAULT_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [email],
      subject: `${code} is your SpotSwap sign-in code`,
      text:
        `Your SpotSwap sign-in code is ${code}\n\n` +
        "It works once and expires in 10 minutes. If you didn't ask for it, you can ignore this email.\n",
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    // Why it failed (an unverified domain, a refused address) is for whoever
    // runs the server, so it goes to the log and not to the visitor.
    console.error(`email provider answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    throw Object.assign(new Error("we couldn't send that email — check the address and try again"), { status: 502 });
  }
}

module.exports = { sendLoginCode };
