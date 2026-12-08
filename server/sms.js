'use strict';

const path = require('path');

// Delivery of one-time sign-in codes by text message, plugged in the same way
// email is (see mailer.js): point SMS_MODULE at a file that exports
//
//     async function sendLoginCode(phone, code) { ... }
//
// server/adapters/sms-twilio.js is one. Without a module:
//   - outside production, codes are printed to the server console
//   - in production, signing in with a mobile number is switched off
//
// Every text message costs money, and sign-in forms are a known way to run up
// someone else's bill ("SMS pumping"). So besides the limits per number and
// per network address elsewhere, there is a cap here on how many texts this
// server will send in an hour, whoever asks.

const HOUR = 60 * 60 * 1000;
const HOURLY_CAP = Number(process.env.SMS_HOURLY_CAP) || 100;

let transport = null;
let sent = []; // when each recent text went out

if (process.env.SMS_MODULE) {
  transport = require(path.resolve(process.env.SMS_MODULE)).sendLoginCode;
  if (typeof transport !== 'function') {
    throw new Error('SMS_MODULE must export a sendLoginCode(phone, code) function');
  }
}

// Whether people can sign in with a mobile number on this server.
function available() {
  return !!transport || process.env.NODE_ENV !== 'production';
}

async function sendLoginCode(phone, code) {
  if (!transport) {
    if (process.env.NODE_ENV === 'production') {
      throw Object.assign(new Error('text message delivery is not configured on this server'), { status: 503 });
    }
    console.log(`[sms] login code for ${phone}: ${code}  (console transport — set SMS_MODULE for real texts)`);
    return;
  }
  const now = Date.now();
  sent = sent.filter((at) => now - at < HOUR);
  if (sent.length >= HOURLY_CAP) {
    throw Object.assign(
      new Error('text messages are paused for the moment — sign in with your email instead, or try again later'),
      { status: 429 }
    );
  }
  sent.push(now);
  await transport(phone, code);
}

// Lets tests capture codes instead of sending them.
function setTransport(fn) {
  transport = fn;
  sent = [];
}

module.exports = { sendLoginCode, setTransport, available, HOURLY_CAP };
