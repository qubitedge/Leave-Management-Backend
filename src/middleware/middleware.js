const { supabaseAdmin } = require('../config/supabase');
const { getProfile } = require('../services/userservice');

const requireAuth = async (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '');

  if (!token) return res.status(401).json({ error: 'No token provided' });

  const { data, error } = await supabaseAdmin.auth.getUser(token);

  if (error || !data?.user) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  req.user = data.user;
  next();
};

// The role comes from the users table. Never read it from user_metadata:
// Supabase lets every signed-in user edit their own user_metadata.
const requireAdmin = [
  requireAuth,
  async (req, res, next) => {
    const profile = await getProfile(req.user.id);
    if (profile?.role !== 'admin') {
      return res.status(403).json({ error: 'Admin only' });
    }
    next();
  },
];

module.exports = { requireAdmin, requireAuth };
