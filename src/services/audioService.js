const { randomUUID } = require('node:crypto');
const { supabaseAdmin } = require('../config/supabase');

const BUCKET = 'voice-audios';
const EXTENSIONS = { 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' };

function audioFormat(file) {
  // The mobile app sends audio/m4a, which some browsers refuse to play. audio/mp4 is the standard name.
  const contentType = /m4a|mp4/.test(file.mimetype) ? 'audio/mp4' : file.mimetype;
  return { contentType, extension: EXTENSIONS[contentType] ?? 'audio' };
}

async function uploadVoiceAudio(file) {
  const { contentType, extension } = audioFormat(file);
  const fileName = `${randomUUID()}.${extension}`;

  const { error } = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(`leave-audios/${fileName}`, file.buffer, { contentType, upsert: false });

  if (error) {
    throw new Error(error.message);
  }

  return { fileName, audioUrl: await getVoiceAudioUrl(fileName) };
}

async function getVoiceAudioUrl(fileName) {
  const { data, error } = await supabaseAdmin.storage
    .from(BUCKET)
    .createSignedUrl(`leave-audios/${fileName}`, 60 * 60);

  if (error) {
    throw new Error(error.message);
  }

  return data.signedUrl;
}

module.exports = {
  audioFormat,
  uploadVoiceAudio,
  getVoiceAudioUrl,
};
