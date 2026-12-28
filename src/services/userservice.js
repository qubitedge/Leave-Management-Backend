const { supabaseAdmin } = require('../config/supabase');

// The title decides the role and the approval level. Clients never choose them.
const TITLES = {
  'Faculty': { role: 'faculty', level: 1 },
  'Associate Prof': { role: 'faculty', level: 1 },
  'Assistant Prof': { role: 'faculty', level: 1 },
  'HOD': { role: 'authority', level: 2 },
  'Principal': { role: 'authority', level: 3 },
  'Registrar': { role: 'authority', level: 4 },
  'Admin': { role: 'admin', level: 100 },
  'System Admin': { role: 'admin', level: 100 },
};

function accessFor(title) {
  // Ignores case: some existing accounts were saved as "faculty"
  const known = Object.keys(TITLES).find((t) => t.toLowerCase() === String(title).trim().toLowerCase());
  if (!known) throw new Error(`Unknown title: ${title}`);
  return TITLES[known];
}

async function getProfile(uid) {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('uid, name, role, title, dept')
    .eq('uid', uid)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  return data;
}

async function createUserAsAdmin(payload) {
  const {
    name,
    email,
    password,
    department,
    title,
    phone,
  } = payload;
  const { role, level } = accessFor(title);

  // 1️⃣ Create auth user
  const { data: authUser, error: authError } =
    await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      phone: phone,
      phone_confirm: true,
      email_confirm: true,
      user_metadata: {
        "role":role,
        "name": name,
        "title": title,
        "dept": department,
        "level": level
        
      },
    });

  if (authError) {
    throw new Error(authError.message);
  }

  const userId = authUser.user.id;


  // 3️⃣ Insert into public.users table
  const { error: dbError } = await supabaseAdmin
    .from('users')
    .insert({
      uid: userId,
      name: name,
      email,
      role,
      dept: department,
      title,
      phone,
      level: level,
    });

  if (dbError) {
    // rollback auth user if db insert fails
    await supabaseAdmin.auth.admin.deleteUser(userId);
    throw new Error(dbError.message);
  }

  return {
    id: userId,
    email,
    role,
  };
}



async function getAllUsers() {
  const { data, error } = await supabaseAdmin
    .from('users')
    .select('*')
    .order('name', { ascending: true });

  if (error) {
    throw new Error(error.message);
  }
  return data;
}

async function updateUserMetadata(uid, payload) {
  const { name, dept, title, phone } = payload;
  const { role, level } = title === undefined ? {} : accessFor(title);

  // 1. Update Auth Metadata
  const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(uid, {
    user_metadata: { name, role, dept, title, level },
    // Staff sign in with their phone, so it has to be on the login and confirmed
    ...(phone && { phone, phone_confirm: true }),
  });

  if (authError) {
    throw new Error(authError.message);
  }

  // 2. Update public.users table
  const { error: dbError } = await supabaseAdmin
    .from('users')
    .update({ name, role, dept, title, phone, level })
    .eq('uid', uid);

  if (dbError) {
    throw new Error(dbError.message);
  }

  return { success: true };
}

async function deleteUser(uid) {
  // Profile first: if the database refuses, the account is left untouched
  // instead of losing its login and keeping its profile.
  const { error: dbError } = await supabaseAdmin
    .from('users')
    .delete()
    .eq('uid', uid);

  if (dbError) {
    throw new Error(
      dbError.code === '23503'
        ? 'This person has leave records, so the account cannot be deleted.'
        : dbError.message
    );
  }

  const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(uid);
  if (authError) {
    throw new Error(authError.message);
  }

  return { success: true };
}

module.exports = {
  accessFor,
  getProfile,
  createUserAsAdmin,
  getAllUsers,
  updateUserMetadata,
  deleteUser,
};
