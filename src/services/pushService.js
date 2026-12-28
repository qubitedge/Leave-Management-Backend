const { createSign } = require('node:crypto');
const { supabaseAdmin } = require('../config/supabase');

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

let cached = { token: null, expiresAt: 0 };

// Google's standard service-account sign-in: a signed JWT in exchange for a one-hour token
async function accessToken(account) {
  if (Date.now() < cached.expiresAt) return cached.token;

  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: account.token_uri,
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key, 'base64url');

  const response = await fetch(account.token_uri, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`,
    }),
  });
  if (!response.ok) throw new Error(`Google sign-in failed: ${await response.text()}`);

  const { access_token, expires_in } = await response.json();
  cached = { token: access_token, expiresAt: Date.now() + (expires_in - 60) * 1000 };
  return access_token;
}

async function send(uids, title, body) {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT || !uids.length) return;
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);

  const { data: devices, error } = await supabaseAdmin.from('device_tokens').select('token').in('uid', uids);
  if (error) throw new Error(error.message);
  if (!devices.length) return;

  const bearer = await accessToken(account);
  await Promise.all(devices.map(async ({ token }) => {
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title, body } } }),
    });
    if (response.status === 404) {
      // The app was removed from that phone, or the person signed out
      await supabaseAdmin.from('device_tokens').delete().eq('token', token);
    } else if (!response.ok) {
      console.error('Notification not sent:', await response.text());
    }
  }));
}

// Never waits and never throws: a notification problem must not block a leave request
function notify(uids, title, body) {
  send(uids, title, body).catch((err) => console.error('Notifications failed:', err.message));
}

async function registerDevice(uid, token) {
  const { error } = await supabaseAdmin.from('device_tokens').upsert({ token, uid });
  if (error) throw new Error(error.message);
}

module.exports = { notify, registerDevice };
