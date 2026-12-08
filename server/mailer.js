'use strict';

const path = require('path');

// Delivery of one-time login codes.
//
// The app stays zero-dependency, so real email is plugged in rather than
// built in: point MAILER_MODULE at a file that exports
//
//     async function sendLoginCode(email, code) { ... }
//
// and wire it to whatever you use. server/adapters/email-resend.js is one,
// ready to use. Without a module:
//   - outside production, codes are printed to the server console
//   - in production, sign-in is refused — codes are never silently logged

let transport = null;
if (process.env.MAILER_MODULE) {
  transport = require(path.resolve(process.env.MAILER_MODULE)).sendLoginCode;
  if (typeof transport !== 'function') {
    throw new Error('MAILER_MODULE must export a sendLoginCode(email, code) function');
  }
}

async function sendLoginCode(email, code) {
  if (transport) return transport(email, code);
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('email delivery is not configured on this server'), { status: 503 });
  }
  console.log(`[mail] login code for ${email}: ${code}  (console transport — set MAILER_MODULE for real email)`);
}

// Lets tests capture codes instead of sending them.
function setTransport(fn) {
  transport = fn;
}

module.exports = { sendLoginCode, setTransport };
