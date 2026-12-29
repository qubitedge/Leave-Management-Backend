const express = require("express");
const multer = require("multer");

const { uploadVoiceAudio, getVoiceAudioUrl } = require("../services/audioService");
const { canPlayAudio, previewLetter, applyForLeave, decideLeave, deleteLeave } = require("../services/leaveService");
const { registerDevice } = require("../services/pushService");
const { requireAuth } = require("../middleware/middleware");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // about 10 minutes of speech
  fileFilter: (req, file, cb) => cb(null, file.mimetype.startsWith("audio/")),
});

router.post("/leaves", requireAuth, upload.single("audio"), async (req, res) => {
  res.status(201).json(await applyForLeave(req.user.id, req.body, req.file));
});

router.post("/leaves/preview", requireAuth, upload.single("audio"), async (req, res) => {
  res.json(await previewLetter(req.user.id, req.body ?? {}, req.file));
});

router.post("/leaves/:id/decision", requireAuth, async (req, res) => {
  await decideLeave(req.user.id, req.params.id, req.body ?? {});
  res.json({ success: true });
});

router.delete("/leaves/:id", requireAuth, async (req, res) => {
  await deleteLeave(req.user.id, req.params.id);
  res.json({ success: true });
});

router.post("/device-token", requireAuth, async (req, res) => {
  const token = req.body?.token;
  if (typeof token !== "string" || !token) {
    return res.status(400).json({ error: "token is required" });
  }
  await registerDevice(req.user.id, token);
  res.json({ success: true });
});

// Only for app versions from before /leaves existed: they save the request themselves.
// Delete this route once everyone has updated.
router.post("/apply-leave", requireAuth, upload.single("audio"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "An audio recording is required" });
  }

  const { fileName, audioUrl } = await uploadVoiceAudio(req.file);
  res.json({ success: true, audioUrl, fileName });
});

router.post("/get-sas-url", requireAuth, async (req, res) => {
  const { blobName } = req.body ?? {};
  if (!blobName) {
    return res.status(400).json({ error: "blobName is required" });
  }

  if (!(await canPlayAudio(req.user.id, blobName))) {
    return res.status(404).json({ error: "Recording not found" });
  }

  res.json({ success: true, sasUrl: await getVoiceAudioUrl(blobName) });
});

module.exports = router;
